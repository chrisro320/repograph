mod targets;
pub use targets::Targets;
use super::{field, node_text, project::{ancestors, join, parent, unquote, Project, Workspace}};
use std::fs::File;
use tree_sitter::Node;

fn library(p: &mut Project, root: &File, dir: &str) -> Option<String> {
    let config = p.config(root,&join(dir,"Cargo.toml")?);
    join(dir,config["lib"]["path"].as_str().unwrap_or("src/lib.rs")).filter(|f| p.file(root,f))
}
fn module_dir(path: &str, entry: bool) -> &str {
    if entry || path.rsplit('/').next() == Some("mod.rs") { parent(path) }
    else { path.strip_suffix(".rs").unwrap_or(path) }
}
fn inline(n: Node<'_>, s: &str) -> Vec<String> {
    let mut v: Vec<_> = std::iter::successors(n.parent(),|n| n.parent()).filter(|n| n.kind() == "mod_item").filter_map(|n| field(n,"name",s).map(|v|v.trim_start_matches("r#").into())).collect(); v.reverse(); v
}
fn extend(mut base: String, parts: &[String]) -> Option<String> { for s in parts {base = join(&base,s)?;} Some(base) }
fn variants(base: &str) -> Vec<String> { vec![format!("{base}.rs"), format!("{base}/mod.rs")] }
pub fn declaration(path: &str, entry: bool, n: Node<'_>, s: &str) -> Vec<String> {
    if n.child_by_field_name("body").is_some() { return vec![]; }
    let parents = inline(n,s);
    for attr in std::iter::successors(n.prev_named_sibling(),|n| n.prev_named_sibling()).take_while(|n| matches!(n.kind(),"attribute_item"|"line_comment"|"block_comment")) {
        if let Some(a) = attr.named_child(0) && a.kind() == "attribute" && a.named_child(0).is_some_and(|x| node_text(x,s)=="path") && let Some(v) = field(a,"value",s) {
            let base = if parents.is_empty() {Some(parent(path).to_owned())} else {extend(module_dir(path,entry).into(),&parents)};
            return base.and_then(|base| join(&base,unquote(v))).into_iter().collect();
        }
    }
    extend(module_dir(path,entry).into(),&parents).and_then(|base| join(&base,field(n,"name",s)?.trim_start_matches("r#"))).map_or_else(Vec::new,|p| variants(&p))
}
fn use_paths(n: Node<'_>, s: &str, prefix: &str, out: &mut Vec<String>, depth: usize) {
    if depth > 64 { return; }
    match n.kind() {
        "use_list" => { for c in n.named_children(&mut n.walk()) { use_paths(c,s,prefix,out,depth+1); } },
        "scoped_use_list" => { if let Some(c) = n.child_by_field_name("list") { let stem = field(n,"path",s).unwrap_or(""); use_paths(c,s,&format!("{prefix}{stem}::"),out,depth+1); } },
        "use_as_clause" => { if let Some(c) = n.child_by_field_name("path") { use_paths(c,s,prefix,out,depth+1); } },
        "identifier"|"self"|"super"|"crate"|"scoped_identifier"|"use_wildcard" => out.push(format!("{prefix}{}",node_text(n,s))),
        _ => (),
    }
}
fn longest<'a>(p: &mut Project, root: &File, mut base: String, parts: impl Iterator<Item=&'a str>, mut hit: Option<String>) -> Option<String> {
    for part in parts {
        match part {
            "self"|"*" => continue,
            "super" => base.truncate(parent(&base).len()),
            _ => base = join(&base,part)?,
        }
        if let Some(f) = variants(&base).into_iter().find(|f| p.file(root,f)) {hit = Some(f);}
    }
    hit
}

pub fn uses(targets: &mut Targets, p: &mut Project, root: &File, path: &str, entry: Option<&str>, n: Node<'_>, s: &str) -> Vec<String> {
    let Some(arg) = n.child_by_field_name("argument") else { return vec![] };
    let mut paths = Vec::new(); use_paths(arg,s,"",&mut paths,0);
    let scope = inline(n,s);
    let is_entry = entry == Some(path);
    let Some(current) = extend(module_dir(path,is_entry).into(),&scope) else {return vec![];};
    let mut result = Vec::new();
    for spec in paths {
        let mut parts = spec.trim_start_matches("::").split("::").map(|s| s.trim().trim_start_matches("r#"));
        let Some(first) = parts.next() else {continue};
        let hit = match first {
            "crate" => entry.map(|f| targets.imported(p,root,f,true,parts).unwrap_or_else(|| f.into())),
            "self"|"super" => {
                let base = if first == "super" {parent(&current)} else {&current};
                let file = entry.filter(|f| parent(f) == base).map(str::to_owned)
                    .or_else(|| variants(base).into_iter().find(|f| p.file(root,f)));
                longest(p,root,base.into(),parts,file)
            },
            name => {
                let local = !spec.starts_with("::");
                let all = std::iter::once(name).chain(parts.clone());
                let declared = if local {
                    targets.imported(p,root,path,is_entry,scope.iter().map(String::as_str).chain(all.clone()))
                        .or_else(|| entry.filter(|f| *f != path || !scope.is_empty())
                            .and_then(|f| targets.imported(p,root,f,true,all.clone())))
                } else { None };
                declared.or_else(|| std::iter::once(current.as_str()).chain(entry.map(parent).filter(|d| *d != current))
                    .filter(|_| local).find_map(|base| longest(p,root,base.into(),all.clone(),None)))
                    .or_else(|| ancestors(parent(path)).find_map(|base| {
                        if !p.file(root,&join(base,"Cargo.toml")?) {return None;}
                        let members = p.members(root,base,Workspace::Rust);
                        let member = members.iter().find(|m| m.name == name)?;
                        let lib = library(p,root,&member.dir)?;
                        Some(targets.imported(p,root,&lib,true,parts.clone()).unwrap_or(lib))
                    }))
            },
        };
        if let Some(f) = hit && f != path && !result.contains(&f) {result.push(f);}
    }
    result
}
