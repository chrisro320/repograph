use super::{declaration, field, inline, library, module_dir};
use crate::{extract::{open, source}, imports::project::{join, parent, Project}};
use rustix::fs::Dir;
use std::{collections::{HashMap, HashSet}, fs::File, rc::Rc};
use tree_sitter::Parser;

struct Module { names: Vec<String>, file: String }

#[derive(Default)]
pub struct Targets {
    packages: HashMap<String, Rc<Vec<String>>>,
    children: HashMap<(String, bool), Rc<Vec<Module>>>,
    owners: HashMap<String, Option<Rc<str>>>,
    parser: Parser,
}

fn below(path: &str, dir: &str) -> bool {
    dir.is_empty() || path.strip_prefix(dir).is_some_and(|tail| tail.starts_with('/'))
}

fn entries(p: &mut Project, root: &File, manifest: &str) -> Vec<String> {
    let dir = parent(manifest);
    let config = p.config(root,manifest);
    let mut roots: Vec<_> = library(p,root,dir).into_iter().collect();
    for (kind, folder, auto) in [("bin","src/bin","autobins"),("test","tests","autotests"),("example","examples","autoexamples"),("bench","benches","autobenches")] {
        let base = join(dir,folder).unwrap();
        if config["package"][auto].as_bool() != Some(false) {
            if kind == "bin" && let Some(main) = join(dir,"src/main.rs").filter(|f| p.file(root,f)) { roots.push(main); }
            if let Some(files) = open(root,&base).and_then(|fd| Dir::read_from(fd).ok()) {
                for entry in files.take(8192).flatten() {
                    let Ok(name) = entry.file_name().to_str() else {continue};
                    if name.starts_with('.') {continue;}
                    let Some(mut f) = join(&base,name) else {continue};
                    if !name.ends_with(".rs") { f.push_str("/main.rs"); }
                    if p.file(root,&f) { roots.push(f); }
                }
            }
        }
        for target in config[kind].as_array().into_iter().flatten() {
            if let Some(path) = target["path"].as_str().and_then(|v| join(dir,v)).filter(|v| p.file(root,v)) { roots.push(path); }
            else if let Some(name) = target["name"].as_str() {
                for rel in [format!("{name}.rs"),format!("{name}/main.rs")] {
                    if let Some(path) = join(&base,&rel).filter(|v| p.file(root,v)) {roots.push(path); break;}
                }
            }
        }
    }
    roots.sort_unstable(); roots.dedup(); roots
}

impl Targets {
    fn modules(&mut self, p: &mut Project, root: &File, path: &str, entry: bool) -> Rc<Vec<Module>> {
        self.children.entry((path.into(),entry)).or_insert_with(|| {
            let mut children = Vec::new();
            if let Some(s) = source(root,path) && s.contains("mod") && self.parser.set_language(&tree_sitter_rust::LANGUAGE.into()).is_ok()
                && let Some(tree) = self.parser.parse(&s,None) {
                let mut cursor = tree.walk();
                loop {
                    let n = cursor.node();
                    if n.kind() == "mod_item" && let Some(name) = field(n,"name",&s)
                        && let Some(file) = declaration(path,entry,n,&s).into_iter().find(|f| p.file(root,f)) {
                        let mut names = inline(n,&s);
                        names.push(name.trim_start_matches("r#").into());
                        children.push(Module { names, file });
                    }
                    if matches!(n.kind(),"source_file"|"mod_item"|"declaration_list") && cursor.goto_first_child() { continue; }
                    while !cursor.goto_next_sibling() { if !cursor.goto_parent() { return Rc::new(children); } }
                }
            }
            Rc::new(children)
        }).clone()
    }

    pub fn imported<'a>(&mut self, p: &mut Project, root: &File, start: &str, entry: bool, mut parts: impl Iterator<Item=&'a str> + Clone) -> Option<String> {
        let mut file = None;
        while parts.clone().next().is_some() {
            let children = self.modules(p,root,file.as_deref().unwrap_or(start),entry && file.is_none());
            let Some(child) = children.iter().find(|child| {
                let mut rest = parts.clone();
                child.names.iter().all(|name| rest.next() == Some(name.as_str()))
            }) else { break; };
            parts.nth(child.names.len()-1);
            file = Some(child.file.clone());
        }
        file
    }

    fn reaches(&mut self, p: &mut Project, root: &File, entry: &str, path: &str) -> bool {
        let mut pending = vec![entry.to_owned()];
        let mut visited = HashSet::new();
        while let Some(file) = pending.pop() {
            if visited.len() >= 128 || !visited.insert(file.clone()) {continue;}
            for child in self.modules(p,root,&file,file == entry).iter() {
                if child.file == path {return true;}
                if below(path,module_dir(&child.file,false)) {pending.push(child.file.clone());}
            }
        }
        false
    }

    pub fn owner(&mut self, p: &mut Project, root: &File, path: &str) -> Option<Rc<str>> {
        if let Some(hit) = self.owners.get(path) {return hit.clone();}
        let dir = parent(path);
        let roots = p.nearest(root,dir,&["Cargo.toml"]).map(|manifest| {
            self.packages.entry(manifest).or_insert_with_key(|m| Rc::new(entries(p,root,m))).clone()
        }).filter(|roots| !roots.is_empty());
        let owner = if let Some(roots) = roots {
            self.select(p,root,path,&roots)
        } else {
            p.nearest(root,dir,&["lib.rs","main.rs"]).and_then(|near| {
                let local: Vec<_> = ["lib.rs","main.rs"].iter().filter_map(|name| join(parent(&near),name).filter(|f| p.file(root,f))).collect();
                self.select(p,root,path,&local)
            })
        };
        self.owners.insert(path.into(),owner.clone()); owner
    }

    fn select(&mut self, p: &mut Project, root: &File, path: &str, roots: &[String]) -> Option<Rc<str>> {
        if let Some(f) = roots.iter().find(|f| f.as_str() == path) {return Some(Rc::from(f.as_str()));}
        let mut plausible = roots.iter().filter(|f| below(path,parent(f))).collect::<Vec<_>>();
        plausible.sort_by_key(|f| std::cmp::Reverse(parent(f).len()));
        if let [only] = plausible.as_slice() { return Some(Rc::from(only.as_str())); }
        plausible.into_iter().chain(roots.iter().filter(|f| !below(path,parent(f))))
            .find(|f| self.reaches(p,root,f,path)).map(|f| Rc::from(f.as_str()))
    }
}
