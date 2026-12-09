use super::{node_text, project::{ancestors, join, Project}};
use std::fs::File;
use tree_sitter::Node;

fn name<'a>(n: Node<'_>, s: &'a str) -> &'a str { node_text(n.child_by_field_name("name").unwrap_or(n),s) }
fn variants(p: &str) -> Vec<String> { vec![format!("{p}.py"),join(p,"__init__.py").unwrap()] }
fn candidates(p: &mut Project, root: &File, dir: &str, spec: &str) -> Vec<String> {
    let dots = spec.len() - spec.trim_start_matches('.').len(); let rel = spec[dots..].replace('.',"/");
    if dots > 0 { return ancestors(dir).nth(dots-1).and_then(|d| join(d,&rel)).into_iter().collect(); }
    let mut result = Vec::new();
    for base in ancestors(dir) {
        if let Some(path) = join(base,&rel) { result.push(path); }
        let manifest = join(base,"pyproject.toml").unwrap(); if !p.file(root,&manifest) {continue;}
        let c = p.config(root,&manifest); let st = &c["tool"]["setuptools"];
        if let Some(map) = st["package-dir"].as_object() { for (package, path) in map {
            let package = package.replace('.',"/");
            let sub = if package.is_empty() {Some(rel.as_str())} else if rel == package {Some("")} else {rel.strip_prefix(&package).and_then(|s| s.strip_prefix('/'))};
            if let Some(sub) = sub && let Some(b) = path.as_str().and_then(|b| join(base,b)) && let Some(path) = join(&b,sub) { result.push(path); }
        } }
        for d in st["packages"]["find"]["where"].as_array().into_iter().flatten().filter_map(|d| d.as_str()).chain(c["tool"]["poetry"]["packages"].as_array().into_iter().flatten().filter_map(|v| v["from"].as_str())) {
            if let Some(p) = join(base,d).and_then(|b| join(&b,&rel)) {result.push(p);}
        }
    }
    let top = rel.split('/').next().unwrap_or("");
    if !result.iter().any(|f| variants(f).iter().any(|f| p.file(root,f)) || p.dir(root,f)) {
        for d in ancestors(dir) { for child in p.dirs(root,d).iter() {
            if join(child,top).is_some_and(|t| p.dir(root,&t) || p.file(root,&format!("{t}.py"))) && let Some(p) = join(child,&rel) { result.push(p); }
        } }
        if !result.iter().any(|f| variants(f).iter().any(|f| p.file(root,f)) || p.dir(root,f)) {
            result.extend(p.package_dirs(root,top).iter().filter_map(|d| join(d,&rel)));
        }
    }
    result
}
pub fn resolve(p: &mut Project, root: &File, dir: &str, n: Node<'_>, s: &str) -> Vec<Vec<String>> {
    let names: Vec<_> = n.children_by_field_name("name",&mut n.walk()).map(|n| name(n,s)).collect(); let mut result = Vec::new();
    let from = n.child_by_field_name("module_name").map(|v| node_text(v,s));
    let modules = from.map_or_else(|| names.clone(), |s| vec![s]);
    for module in modules {
        let local = module.starts_with('.'); let bases = candidates(p,root,dir,module);
        let Some(base) = bases.iter().find(|b| variants(b).iter().any(|f| p.file(root,f)) || p.dir(root,b)).or_else(|| local.then(|| bases.first()).flatten()) else {continue;};
        let base_files = variants(base);
        let has_base = base_files.iter().any(|f| p.file(root,f));
        let only_dots = module.bytes().all(|b| b == b'.');
        let mut use_base = from.is_none() || names.is_empty();
        if from.is_some() {
            for sub in &names {
                if let Some(sub) = join(base,sub) {
                    let files = variants(&sub);
                    if files.iter().any(|f| p.file(root,f)) || only_dots && !has_base {
                        result.push(files);
                        continue;
                    }
                }
                use_base = true;
            }
        }
        if use_base && (has_base || local && !only_dots) { result.push(base_files); }
    }
    result
}
