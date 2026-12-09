mod include;
mod javascript;
mod project;
mod python;
mod rust;

use crate::languages::Grammar;
use project::{join, parent, unquote, Project, Workspace};
use serde::Serialize;
use std::fs::File;
use tree_sitter::{Node, Parser};

#[derive(Serialize)]
pub struct Edge { target: String, kind: &'static str, line: usize, #[serde(skip_serializing_if="Vec::is_empty")] alternatives: Vec<String> }
#[derive(Default)]
pub struct Imports { project: Project, includes: include::Includes, aliases: javascript::Aliases, rust: rust::Targets }
fn node_text<'a>(n: Node<'_>, s: &'a str) -> &'a str { &s[n.byte_range()] }
fn field<'a>(n: Node<'_>, f: &str, s: &'a str) -> Option<&'a str> { Some(node_text(n.child_by_field_name(f)?,s)) }
fn literal<'a>(n: Node<'_>, s: &'a str) -> Option<&'a str> {
    let t = node_text(n,s); let q = *t.as_bytes().first()?;
    (matches!(q,b'\''|b'"'|b'`') && t.len()>1 && t.as_bytes().last() == Some(&q) && !t[1..t.len()-1].contains(['\\','\n','\r'])).then(|| &t[1..t.len()-1])
}
fn jvm(project: &mut Project, root: &File, dir: &str, package: &str, import: &str) -> Option<String> {
    let package_path = package.replace('.',"/");
    let base = [package_path.as_str(),package].into_iter().find_map(|p| dir.strip_suffix(p).filter(|d| d.is_empty() || d.ends_with('/')).map(|d| d.trim_end_matches('/')))?;
    let mut spec = import.trim_end_matches(';').split_whitespace().find(|v| !matches!(*v,"import"|"static"))?;
    let wildcard = spec.ends_with(".*"); spec = spec.trim_end_matches(".*");
    loop {
        let path = join(base,&spec.replace('.',"/"))?;
        for path in [Some(path),spec.strip_prefix(package).and_then(|s| s.strip_prefix('.')).and_then(|s| join(dir,&s.replace('.',"/")))] .into_iter().flatten() {
            for ext in ["java","kt"] { let f = format!("{path}.{ext}"); if project.file(root,&f) {return Some(f);} }
            if wildcard && project.dir(root,&path) {return Some(path);}
        }
        spec = spec.rsplit_once('.')?.0;
    }
}
fn go(project: &mut Project, root: &File, dir: &str, spec: &str) -> Option<String> {
    let mut best = None;
    for name in ["go.work","go.mod"] {
        let Some(config) = project.nearest(root,dir,&[name]) else {continue;}; let members = project.members(root,parent(&config),Workspace::Go);
        for m in members.iter() {
            if let Some(sub) = spec.strip_prefix(&m.name).filter(|s| s.is_empty() || s.starts_with('/'))
                && best.as_ref().is_none_or(|(len,_)| m.name.len() > *len)
                && let Some(p) = join(&m.dir,sub.trim_start_matches('/')) && project.dir(root,&p) {
                best = Some((m.name.len(), if p.is_empty() {".".into()} else {p}));
            }
        }
    }
    best.map(|(_,p)| p)
}
impl Imports {
    pub fn collect(&mut self, root: &File, lang: Grammar, parser: &mut Parser, path: &str, s: &str) -> Option<Vec<Edge>> {
        use Grammar::*;
        let keywords: &[&str] = match lang { Ts|Tsx|Js => &["import","export","require"], Rust => &["mod","use"], Python|Go|Java|Kotlin => &["import"], C|Cpp => &["include"], Gd => &["res://"], _ => &[] };
        if !keywords.iter().any(|k| s.contains(k)) { return Some(Vec::new()); }
        let tree = parser.parse(s,None)?; let mut cursor = tree.walk(); let dir = parent(path); let p = &mut self.project;
        let rust_root = (lang == Rust).then(|| self.rust.owner(p,root,path)).flatten();
        let mut edges: Vec<Edge> = Vec::new(); let mut package = ""; let mut bytes = 0;
        loop {
            let n = cursor.node(); let line = n.start_position().row + 1;
            let mut add = |kind, mut candidates: Vec<String>| {
                candidates.retain(|p| !p.is_empty()); candidates.dedup();
                let mut iter = candidates.into_iter(); let Some(target) = iter.next() else {return;};
                if edges.iter().rev().take_while(|e| e.line == line).any(|e| e.target == target && e.kind == kind) {return;}
                let alternatives: Vec<_> = iter.collect(); bytes += 32 + target.len() + alternatives.iter().map(|s|s.len()+3).sum::<usize>();
                edges.push(Edge {target, kind, line, alternatives});
            };
            match (lang,n.kind()) {
                (Js|Ts|Tsx,"import_statement"|"export_statement"|"import_require_clause"|"call_expression") => {
                    let source = n.child_by_field_name("source").or_else(|| {
                        if !matches!(field(n,"function",s)?,"require"|"import") {return None;}
                        n.child_by_field_name("arguments")?.named_child(0)
                    });
                    if let Some(spec) = source.and_then(|n| literal(n,s)) {add("import",javascript::resolve(&mut self.aliases,p,root,dir,spec));}
                },
                (Rust,"mod_item") => add("mod",rust::declaration(path,rust_root.as_deref() == Some(path),n,s)),
                (Rust,"use_declaration") => { for f in rust::uses(&mut self.rust,p,root,path,rust_root.as_deref(),n,s) { add("use",vec![f]); } },
                (Python,"import_statement"|"import_from_statement") => { for files in python::resolve(p,root,dir,n,s) { add("import",files); } },
                (Go,"import_spec") => { if let Some(f) = field(n,"path",s).and_then(|s| go(p,root,dir,unquote(s))) { add("import",vec![f]); } },
                (C|Cpp,"preproc_include") => {
                    if let Some(spec) = n.child_by_field_name("path").and_then(|n| literal(n,s)) {
                        add("include",self.includes.resolve(p,root,dir,spec));
                    }
                },
                (Java|Kotlin,"package_declaration"|"package_header") => {
                    package = n.named_children(&mut n.walk()).find(|n| matches!(n.kind(),"identifier"|"scoped_identifier"|"qualified_identifier")).map_or("",|n| node_text(n,s));
                },
                (Java|Kotlin,"import_declaration"|"import") => { if let Some(f) = jvm(p,root,dir,package,node_text(n,s)) { add("import",vec![f]); } },
                (Gd,"extends_statement"|"call") => {
                    let arg = if n.kind() == "extends_statement" {n.named_child(0)} else if n.named_child(0).is_some_and(|v| matches!(node_text(v,s),"preload"|"load")) { n.child_by_field_name("arguments").and_then(|a| a.named_child(0)) } else {None};
                    if let Some(spec) = arg.and_then(|n| literal(n,s)).and_then(|s| s.strip_prefix("res://")) && let Some(config) = p.nearest(root,dir,&["project.godot"]) && let Some(path) = join(parent(&config),spec) { add("load",vec![path]); }
                },
                _ => (),
            }
            if bytes > 246 << 10 {return None;}
            if cursor.goto_first_child() {continue;}
            while !cursor.goto_next_sibling() { if !cursor.goto_parent() {return Some(edges);} }
        }
    }
}
