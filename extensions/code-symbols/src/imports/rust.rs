use super::{field, node_text, project::{ancestors, join, parent, unquote, Project, Workspace}};
use std::fs::File;
use tree_sitter::Node;

fn crate_entry(p: &mut Project, root: &File, dir: &str) -> Option<String> {
    let config = p.config(root,&join(dir,"Cargo.toml")?);
    [config["lib"]["path"].as_str().unwrap_or("src/lib.rs"),"src/main.rs"].iter().find_map(|rel| join(dir,rel).filter(|f| p.file(root,f)))
}
fn module_dir(path: &str, p: &mut Project, root: &File) -> String {
    let dir = parent(path); let name = path.rsplit('/').next().unwrap();
    if matches!(name,"lib.rs"|"main.rs"|"mod.rs") || dir.rsplit('/').next().is_some_and(|d| matches!(d,"bin"|"tests"|"examples"|"benches"))
        || p.nearest(root,dir,&["Cargo.toml"]).and_then(|m| crate_entry(p,root,parent(&m))).as_deref() == Some(path) { dir.to_owned() }
    else { path.trim_end_matches(".rs").into() }
}
fn inline(n: Node<'_>, s: &str) -> Vec<String> {
    let mut v: Vec<_> = std::iter::successors(n.parent(),|n| n.parent()).filter(|n| n.kind() == "mod_item").filter_map(|n| field(n,"name",s).map(|v|v.trim_start_matches("r#").into())).collect(); v.reverse(); v
}
fn extend(mut base: String, parts: &[String]) -> Option<String> { for s in parts {base = join(&base,s)?;} Some(base) }
fn variants(base: &str) -> Vec<String> { vec![format!("{base}.rs"), format!("{base}/mod.rs")] }
pub fn declaration(p: &mut Project, root: &File, path: &str, n: Node<'_>, s: &str) -> Vec<String> {
    if n.child_by_field_name("body").is_some() { return vec![]; }
    let parents = inline(n,s);
    for attr in std::iter::successors(n.prev_named_sibling(),|n| n.prev_named_sibling()).take_while(|n| matches!(n.kind(),"attribute_item"|"line_comment"|"block_comment")) {
        if let Some(a) = attr.named_child(0) && a.kind() == "attribute" && a.named_child(0).is_some_and(|x| node_text(x,s)=="path") && let Some(v) = field(a,"value",s) {
            let base = if parents.is_empty() {Some(parent(path).to_owned())} else {extend(module_dir(path,p,root),&parents)};
            return base.and_then(|base| join(&base,unquote(v))).into_iter().collect();
        }
    }
    extend(module_dir(path,p,root),&parents).and_then(|base| join(&base,field(n,"name",s)?.trim_start_matches("r#"))).map_or_else(Vec::new,|p| variants(&p))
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
pub fn uses(p: &mut Project, root: &File, path: &str, n: Node<'_>, s: &str) -> Vec<String> {
    let Some(arg) = n.child_by_field_name("argument") else { return vec![] }; let mut paths = Vec::new(); use_paths(arg,s,"",&mut paths,0);
    let dir = parent(path); let mut result = Vec::new();
    for spec in paths {
        let mut parts = spec.trim_start_matches("::").split("::").map(|s| s.trim().trim_start_matches("r#")).peekable(); let Some(first) = parts.next() else { continue };
        let entry = match first {
            "super"|"self" => None,
            "crate" => p.nearest(root,dir,&["Cargo.toml"]).and_then(|m| crate_entry(p,root,parent(&m))).or_else(|| p.nearest(root,dir,&["lib.rs","main.rs"])),
            name => ancestors(dir).filter(|d| p.file(root,&join(d,"Cargo.toml").unwrap())).collect::<Vec<_>>().into_iter().find_map(|base| {
                let members = p.members(root,base,Workspace::Rust); let member = members.iter().find(|m| m.name == name)?; crate_entry(p,root,&member.dir)
            }),
        };
        let mut base = if matches!(first,"self"|"super") { let Some(mut b) = extend(module_dir(path,p,root),&inline(n,s)) else {continue}; if first=="super" { b.truncate(parent(&b).len()); } b }
            else if let Some(e) = &entry { parent(e).to_owned() } else {continue};
        let mut hit = entry;
        if matches!(first,"self"|"super") { hit = variants(&base).into_iter().find(|f| p.file(root,f)).or_else(|| ["lib.rs","main.rs"].into_iter().find_map(|f| join(&base,f).filter(|p0| p.file(root,p0)))); }
        for part in parts {
            if part == "self" || part == "*" {continue;}
            if part == "super" {base.truncate(parent(&base).len());} else if let Some(next) = join(&base,part) { base = next; } else { break; }
            if let Some(f) = variants(&base).into_iter().find(|f| p.file(root,f)) {hit = Some(f);}
        }
        if let Some(f) = hit && f != path && !result.contains(&f) {result.push(f);}
    }
    result
}
