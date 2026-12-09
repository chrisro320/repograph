use super::project::{ancestors, join, parent, Project, Workspace};
use serde_json::Value;
use std::{collections::HashSet, fs::File};

const EXT: &[&str] = &["ts", "tsx", "d.ts", "js", "jsx", "mjs", "cjs"];
fn probes(p: String, out: &mut Vec<String>) {
    if let Some((stem, ext)) = p.rsplit_once('.') && (EXT.contains(&ext) || matches!(ext,
        "mts"|"cts"|"json"|"css"|"scss"|"sass"|"less"|"svg"|"png"|"jpg"|"jpeg"|"webp"|"gif"|"ico"|"wasm"|"html"|"vue"|"svelte"|"woff"|"woff2")) {
        out.push(p.clone());
        if matches!(ext,"js"|"jsx"|"mjs"|"cjs") { for e in EXT { out.push(format!("{stem}.{e}")); } }
    } else {
        for sep in [".","/index."] { for ext in EXT { out.push(format!("{p}{sep}{ext}")); } }
        out.push(p);
    }
}
fn capture<'a>(pattern: &str, spec: &'a str) -> Option<&'a str> {
    if let Some((pre,post)) = pattern.split_once('*') { spec.strip_prefix(pre)?.strip_suffix(post) }
    else { (pattern == spec).then_some("") }
}
#[derive(Default)]
struct Options { base: Option<String>, paths: Option<(String,Value)> }
#[derive(Default)]
pub struct Aliases(std::collections::HashMap<String, Options>);

fn package<'a>(project: &mut Project, root: &File, dir: &str, spec: &'a str) -> Option<(String, &'a str)> {
    for d in ancestors(dir) {
        if !["package.json","pnpm-workspace.yaml"].iter().any(|f| project.file(root,&join(d,f).unwrap())) { continue; }
        let members = project.members(root,d,Workspace::Js);
        if let Some(m) = members.iter().find(|m| spec.strip_prefix(&m.name).is_some_and(|s| s.is_empty() || s.starts_with('/'))) {
            return Some((m.dir.clone(), spec[m.name.len()..].trim_start_matches('/')));
        }
    }
    None
}
fn options(project: &mut Project, root: &File, path: &str, seen: &mut HashSet<String>, out: &mut Options) {
    if seen.len() >= 24 || !seen.insert(path.to_owned()) { return; }
    let c = project.config(root,path); let dir = parent(path);
    let parents = &c["extends"];
    for p in parents.as_str().into_iter().chain(parents.as_array().into_iter().flatten().filter_map(Value::as_str)) {
        let target = if p.starts_with('.') {join(dir,p)} else {
            package(project,root,dir,p).and_then(|(d,sub)| if sub.is_empty() {
                let pkg = project.config(root,&join(&d,"package.json")?); join(&d,pkg["tsconfig"].as_str().unwrap_or("tsconfig.json"))
            } else {join(&d,sub)})
        };
        if let Some(mut p) = target {
            if project.dir(root,&p) { p = join(&p,"tsconfig.json").unwrap(); }
            else if !p.ends_with(".json") { p.push_str(".json"); }
            options(project,root,&p,seen,out);
        }
    }
    let opts = &c["compilerOptions"];
    if let Some(p) = opts["baseUrl"].as_str() { out.base = join(dir,p); }
    if opts["paths"].is_object() { out.paths = Some((dir.to_owned(),opts["paths"].clone())); }
}
fn entries(v: &Value, star: &str, result: &mut Vec<String>) {
    match v {
        Value::String(p) => result.push(p.replace('*',star)),
        Value::Array(items) => { for v in items { entries(v,star,result); } },
        Value::Object(map) => { for key in ["import","types","default","require","browser","node"] { if let Some(v) = map.get(key) { entries(v,star,result); } } },
        _ => (),
    }
}
pub fn resolve(aliases: &mut Aliases, project: &mut Project, root: &File, dir: &str, spec: &str) -> Vec<String> {
    if spec.is_empty() || spec.starts_with(['.','/','#']) || spec.contains([':', '\\','?','!']) { return Vec::new(); }
    let mut out = Vec::new();
    if let Some(path) = project.nearest(root,dir,&["tsconfig.json","jsconfig.json"]) {
        let opts = aliases.0.entry(path).or_insert_with_key(|path| {
            let mut opts = Options::default(); options(project,root,path,&mut HashSet::new(),&mut opts); opts
        });
        if let Some((dir, paths)) = &opts.paths && let Some((pat, vals)) = paths.as_object().unwrap().iter().filter(|(pat,_)| capture(pat,spec).is_some()).max_by_key(|(pat,_)| (usize::from(!pat.contains('*')),pat.split('*').next().unwrap().len())) {
            for p in vals.as_array().into_iter().flatten().filter_map(Value::as_str) {
                if let Some(p) = join(opts.base.as_deref().unwrap_or(dir),&p.replace('*',capture(pat,spec).unwrap())) { probes(p,&mut out); }
            }
            if out.iter().any(|p| project.file(root,p)) { return out; } out.clear();
        }
        if let Some(base) = &opts.base && let Some(p) = join(base,spec) {
            probes(p,&mut out); if out.iter().any(|p| project.file(root,p)) { return out; } out.clear();
        }
    }
    if let Some((member,sub)) = package(project,root,dir,spec) {
        let pkg = project.config(root,&join(&member,"package.json").unwrap());
        let exp = &pkg["exports"];
        let key = if sub.is_empty() { ".".to_owned() } else { format!("./{sub}") };
        let mut paths = Vec::new();
        if let Some(map) = exp.as_object()
            && let Some((pat,v)) = map.iter().filter(|(pat,_)| capture(pat,&key).is_some()).max_by_key(|(pat,_)| (!pat.contains('*'),pat.len())) {
            entries(v,capture(pat,&key).unwrap(),&mut paths);
        } else if sub.is_empty() { entries(exp,"",&mut paths); }
        if sub.is_empty() {
            for field in ["module","main","types"] {
                if let Some(p) = pkg[field].as_str() { paths.push(p.to_owned()); }
            }
            paths.extend(["src/index".into(),"index".into()]);
        } else { paths.extend([sub.into(),format!("src/{sub}")]); }
        for p in paths { if let Some(p) = join(&member,&p) { probes(p,&mut out); } }
    }
    out
}
