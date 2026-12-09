use crate::extract::{open, source, valid_path};
use globset::GlobBuilder;
use regex::Regex;
use rustix::fs::{Dir, FileType};
use serde_json::Value;
use std::{collections::HashMap, fs::File, rc::Rc, sync::LazyLock};

pub fn parent(p: &str) -> &str { p.rsplit_once('/').map_or("", |(d, _)| d) }
pub fn ancestors(p: &str) -> impl Iterator<Item = &str> { std::iter::successors(Some(p), |p| (!p.is_empty()).then(|| parent(p))) }
pub fn join(base: &str, rel: &str) -> Option<String> {
    if rel.starts_with('/') || rel.contains('\\') || rel.chars().any(char::is_control) { return None; }
    let mut p = base.to_owned();
    for part in rel.split('/') {
        match part {
            "" | "." => (),
            ".." if p.is_empty() => return None,
            ".." => p.truncate(parent(&p).len()),
            _ => { if !p.is_empty() { p.push('/'); } p.push_str(part); }
        }
    }
    Some(p)
}

#[derive(Default)]
pub struct Project {
    kinds: HashMap<String, Option<bool>>,
    configs: HashMap<String, Rc<Value>>,
    dirs: HashMap<String, Rc<Vec<String>>>,
    workspaces: HashMap<(String, Workspace), Rc<Vec<Member>>>,
    package_dirs: Option<HashMap<String, Vec<String>>>,
}
#[derive(Clone, Copy, Eq, Hash, PartialEq)]
pub enum Workspace { Js, Rust, Go }
pub struct Member { pub name: String, pub dir: String }

impl Project {
    fn kind(&mut self, root: &File, p: &str) -> Option<bool> {
        if p.is_empty() { return Some(true); }
        if let Some(k) = self.kinds.get(p) { return *k; }
        let k = open(root, p).and_then(|f| f.metadata().ok()).and_then(|m| if m.is_dir() {Some(true)} else {m.is_file().then_some(false)});
        self.kinds.insert(p.into(), k); k
    }
    pub fn file(&mut self, root: &File, p: &str) -> bool { self.kind(root,p) == Some(false) }
    pub fn dir(&mut self, root: &File, p: &str) -> bool { self.kind(root,p) == Some(true) }
    pub fn nearest(&mut self, root: &File, dir: &str, names: &[&str]) -> Option<String> {
        ancestors(dir).find_map(|d| names.iter().find_map(|n| join(d,n).filter(|p| self.file(root,p))))
    }
    pub fn config(&mut self, root: &File, p: &str) -> Rc<Value> {
        if let Some(v) = self.configs.get(p) { return v.clone(); }
        let v = source(root,p).and_then(|s| if p.ends_with(".toml") { toml::from_str(&s).ok() }
            else if p.ends_with(".json") { jsonc(&s) } else { Some(Value::String(s)) });
        let v = Rc::new(v.unwrap_or(Value::Null));
        self.configs.insert(p.into(),v.clone()); v
    }
    pub fn dirs(&mut self, root: &File, base: &str) -> Rc<Vec<String>> {
        if let Some(v) = self.dirs.get(base) { return v.clone(); }
        let d = if base.is_empty() { Dir::read_from(root).ok() } else { open(root,base).and_then(|f| Dir::read_from(f).ok()) };
        let mut v = Vec::new();
        for entry in d.into_iter().flatten().take(8192).flatten() {
            if !matches!(entry.file_type(), FileType::Directory | FileType::Unknown) { continue; }
            let Ok(n) = entry.file_name().to_str() else { continue };
            if matches!(n,".git" | "node_modules" | "target" | ".venv") || !valid_path(n) { continue; }
            if let Some(path) = join(base,n) && (entry.file_type() == FileType::Directory || self.dir(root,&path)) { v.push(path); }
        }
        v.sort_unstable(); let v = Rc::new(v); self.dirs.insert(base.into(),v.clone()); v
    }
    pub fn package_dirs(&mut self, root: &File, top: &str) -> &[String] {
        if self.package_dirs.is_none() {
            let mut found: HashMap<String, Vec<String>> = HashMap::new();
            let mut dirs = std::collections::VecDeque::from([String::new()]);
            let mut remaining = 2048;
            while let Some(dir) = dirs.pop_front() {
                for child in self.dirs(root,&dir).iter() {
                    let name = child.rsplit('/').next().unwrap();
                    if remaining == 0 { break; }
                    if name.starts_with('.') || matches!(name,"site-packages"|"dist-packages"|"__pycache__") { continue; }
                    remaining -= 1;
                    found.entry(name.into()).or_default().push(dir.clone());
                    dirs.push_back(child.clone());
                }
                if remaining == 0 { break; }
            }
            self.package_dirs = Some(found);
        }
        self.package_dirs.as_ref().unwrap().get(top).map_or(&[],Vec::as_slice)
    }
    fn expand(&mut self, root: &File, dir: &str, pattern: &str, out: &mut Vec<String>, fuel: &mut usize) {
        if *fuel == 0 { return; } *fuel -= 1;
        let (head, tail) = pattern.split_once('/').unwrap_or((pattern,""));
        if head == "**" {
            self.expand(root, dir, tail, out, fuel);
            for d in self.dirs(root,dir).iter() { self.expand(root,d,pattern,out,fuel); }
        } else if head.contains(['*','?','[','{']) {
            let Ok(g) = GlobBuilder::new(head).build() else { return }; let m = g.compile_matcher();
            for d in self.dirs(root,dir).iter().filter(|p| m.is_match(p.rsplit('/').next().unwrap())) { self.expand(root,d,tail,out,fuel); }
        } else if let Some(d) = join(dir,head) && self.dir(root,&d) {
            if tail.is_empty() { out.push(d); } else { self.expand(root,&d,tail,out,fuel); }
        }
    }
    pub fn members(&mut self, root: &File, base: &str, ws: Workspace) -> Rc<Vec<Member>> {
        let key = (base.to_owned(),ws);
        if let Some(v) = self.workspaces.get(&key) { return v.clone(); }
        let mut patterns = Vec::new(); let mut exclude = Vec::new();
        let manifest = match ws {
            Workspace::Js => {
                let pkg = self.config(root,&join(base,"package.json").unwrap());
                let w = &pkg["workspaces"]; patterns.extend(strings(w.get("packages").unwrap_or(w)));
                if let Some(yaml) = self.config(root,&join(base,"pnpm-workspace.yaml").unwrap()).as_str() {
                    let mut packages = false;
                    for l in yaml.lines().map(|l| l.split('#').next().unwrap().trim_end()).filter(|l| !l.is_empty()) {
                        let s = l.trim();
                        if let Some(rest) = s.strip_prefix("packages:") { packages = true; patterns.extend(rest.trim().trim_matches(['[',']']).split(',').map(unquote).filter(|s| !s.is_empty()).map(String::from)); }
                        else if packages && let Some(p) = s.strip_prefix('-') { patterns.push(unquote(p).into()); }
                        else if l == s { packages = false; }
                    }
                }
                "package.json"
            },
            Workspace::Rust => {
                let c = self.config(root,&join(base,"Cargo.toml").unwrap()); patterns.extend(strings(&c["workspace"]["members"])); exclude.extend(strings(&c["workspace"]["exclude"])); "Cargo.toml"
            },
            Workspace::Go => {
                let c = self.config(root,&join(base,"go.work").unwrap()); let mut block = false;
                for l in c.as_str().unwrap_or("").lines().map(|l| l.split("//").next().unwrap().trim()) {
                    if l == ")" { block = false; } else if let Some(v) = l.strip_prefix("use").filter(|v| v.starts_with(char::is_whitespace)) { if v.trim() == "(" { block = true; } else { patterns.push(unquote(v).into()); } } else if block && !l.is_empty() { patterns.push(unquote(l).into()); }
                }
                "go.mod"
            },
        };
        let mut dirs = vec![base.to_owned()]; let mut fuel = 4096;
        for p in patterns { if let Some(p) = p.strip_prefix('!') { exclude.push(p.into()); } else if !p.starts_with('/') && p.len() <= 512 { self.expand(root,base,&p,&mut dirs,&mut fuel); } }
        dirs.sort_unstable(); dirs.dedup(); let excludes: Vec<_> = exclude.iter().filter_map(|p| GlobBuilder::new(p).literal_separator(true).build().ok().map(|g| g.compile_matcher())).collect();
        let mut members = Vec::new();
        for dir in dirs {
            if excludes.iter().any(|g| g.is_match(dir.strip_prefix(base).unwrap_or(&dir).trim_start_matches('/'))) { continue; }
            let config = self.config(root,&join(&dir,manifest).unwrap());
            let name = match ws { Workspace::Rust => config["lib"]["name"].as_str().or(config["package"]["name"].as_str()), Workspace::Js => config["name"].as_str(), Workspace::Go => config.as_str().and_then(|s| s.lines().find_map(|l| { let mut w = l.split_whitespace(); (w.next()? == "module").then(|| w.next().map(unquote)).flatten() })) };
            if let Some(name) = name { members.push(Member { name: if ws == Workspace::Rust {name.replace('-',"_")} else {name.into()}, dir }); }
        }
        let members = Rc::new(members); self.workspaces.insert(key,members.clone()); members
    }
}
fn strings(v: &Value) -> impl Iterator<Item=String> + '_ { v.as_array().into_iter().flatten().filter_map(|v| v.as_str().map(str::to_owned)) }
pub fn unquote(s: &str) -> &str { s.trim().trim_matches(['\'', '"', '`']) }
fn jsonc(s: &str) -> Option<Value> {
    if let Ok(v) = serde_json::from_str(s) { return Some(v); }
    static TOKEN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#""(?:\\.|[^"\\])*"|(?s:/\*.*?\*/)|//[^\r\n]*"#).unwrap());
    static TRAIL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#""(?:\\.|[^"\\])*"|,\s*([}\]])"#).unwrap());
    let s = TOKEN.replace_all(s.trim_start_matches('\u{feff}'),|c: &regex::Captures| if c[0].starts_with('/') {" ".to_owned()} else {c[0].to_owned()});
    serde_json::from_str(&TRAIL.replace_all(&s,|c: &regex::Captures| c.get(1).unwrap_or(c.get(0).unwrap()).as_str().to_owned())).ok()
}
