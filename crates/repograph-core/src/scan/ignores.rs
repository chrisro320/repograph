use crate::{api::IgnoredDir, config::{Config, PathGlob}, paths::below};
use ignore::gitignore::{Gitignore, GitignoreBuilder};
use std::{collections::HashMap, io::{BufRead, BufReader, Read}, path::{Path, PathBuf}, sync::{Arc, RwLock}};

const FALLBACK: &str = include_str!("../../defaults/ignore");
const TAG: &str = "CACHEDIR.TAG";
const SIGNATURE: &[u8; 43] = b"Signature: 8a477f597d28d172789f06886806bc55";

#[derive(Clone)]
struct Origin {
    source: Arc<str>,
    line: usize,
}

struct Layer {
    rules: Gitignore,
    origins: HashMap<String, Origin>,
    parent: Option<Arc<Layer>>,
}

#[derive(Clone, Default)]
pub(super) struct Directory {
    layer: Option<Arc<Layer>>,
    pub(super) ignored: bool,
    origin: Option<Origin>,
    pub(super) tagged: bool,
}

impl Directory {
    fn reason(&self, path: &Path, dir: bool) -> Option<&Origin> {
        if self.ignored || self.tagged { return self.origin.as_ref(); }
        let mut layer = self.layer.as_deref();
        while let Some(level) = layer {
            match level.rules.matched(path, dir) {
                ignore::Match::Ignore(g) => return level.origins.get(g.original().trim_end_matches(' ')),
                ignore::Match::Whitelist(_) => return None,
                ignore::Match::None => layer = level.parent.as_deref(),
            }
        }
        None
    }

    pub(super) fn matches(&self, path: &Path, dir: bool) -> bool {
        if self.ignored || self.tagged { return true; }
        let mut layer = self.layer.as_deref();
        while let Some(level) = layer {
            let m = level.rules.matched(path, dir);
            if !m.is_none() { return m.is_ignore(); }
            layer = level.parent.as_deref();
        }
        false
    }
}

pub struct IgnoreRules {
    root: PathBuf,
    defaults: bool,
    zones: Vec<String>,
    include: Vec<PathGlob>,
    directories: RwLock<HashMap<PathBuf, Directory>>,
}

impl IgnoreRules {
    pub fn new(root: &Path, config: &Config) -> Self {
        Self { root: root.into(), defaults: config.scan.default_ignores,
            zones: config.zones.values().flat_map(|z| z.paths.iter().cloned()).collect(),
            include: config.scan.include.clone(), directories: Default::default() }
    }

    pub(crate) fn included(&self, rel: &str, ancestor: bool) -> bool {
        self.zones.iter().any(|z| below(rel, z) || (ancestor && below(z, rel)))
            || self.include.iter().any(|g| g.includes(rel, ancestor))
    }

    pub(super) fn skipped(&self, rel: &str, path: &Path) -> Option<IgnoredDir> {
        let dir = self.directory(path);
        dir.origin.map(|o| IgnoredDir { path: rel.into(), source: o.source, line: o.line })
    }

    pub(super) fn directory(&self, dir: &Path) -> Directory {
        if !dir.starts_with(&self.root) { return Directory::default(); }
        let cached = self.directories.read().unwrap();
        if let Some(d) = cached.get(dir) { return d.clone(); }
        if let Some(parent) = dir.parent().and_then(|p| cached.get(p)).cloned() {
            drop(cached);
            return self.load(dir, parent);
        }
        let mut missing = Vec::new();
        let mut ctx = Directory::default();
        for p in dir.ancestors() {
            if let Some(d) = cached.get(p) { ctx = d.clone(); break; }
            missing.push(p);
            if p == self.root { break; }
        }
        drop(cached);
        for p in missing.into_iter().rev() {
            ctx = self.load(p, ctx);
            if ctx.ignored || ctx.tagged { break; }
        }
        ctx
    }

    fn load(&self, dir: &Path, mut ctx: Directory) -> Directory {
        let root = dir == self.root;
        if !root && let Some(reason) = ctx.reason(dir, true).cloned() {
            ctx.ignored = true;
            ctx.origin = Some(reason);
            return ctx;
        }
        if !dir.is_dir() { return ctx; }
        let mut signature = [0; SIGNATURE.len()];
        ctx.tagged = super::header::scan(&dir.join(TAG)).is_ok_and(|mut f| {
            f.read_exact(&mut signature).is_ok() && signature == *SIGNATURE
        });
        if ctx.tagged {
            ctx.origin = Some(Origin { source: crate::paths::repo_key(&dir.strip_prefix(&self.root).unwrap().join(TAG)).unwrap_or_default().into(), line: 1 });
        } else {
            let mut builder = GitignoreBuilder::new(dir);
            let mut origins = HashMap::new();
            if root && self.defaults {
                let source = Arc::from("builtin:defaults/ignore");
                for (n, line) in FALLBACK.lines().enumerate() {
                    add_line(&mut builder, &mut origins, &source, n + 1, line);
                }
            }
            if root { add_file(&mut builder, &mut origins, &self.root, &dir.join(".git/info/exclude")); }
            add_file(&mut builder, &mut origins, &self.root, &dir.join(".gitignore"));
            add_file(&mut builder, &mut origins, &self.root, &dir.join(".ignore"));
            if let Ok(rules) = builder.build() && !rules.is_empty() {
                ctx.layer = Some(Arc::new(Layer { rules, origins, parent: ctx.layer }));
            }
        }
        self.directories.write().unwrap().insert(dir.into(), ctx.clone());
        ctx
    }

    pub(super) fn missing(&self, rel: &str) -> bool {
        let path = self.root.join(rel);
        let dirs = self.directories.read().unwrap();
        let mut ancestors = path.ancestors().skip(1);
        let Some((base, ctx)) = ancestors.find_map(|p| dirs.get(p).map(|ctx| (p, ctx))) else { return false };
        ctx.matches(&path, rel.ends_with('/'))
            || path.ancestors().skip(1).take_while(|p| *p != base).any(|p| ctx.matches(p, true))
    }

    pub fn ignored(&self, path: &Path, is_dir: bool) -> bool {
        if !path.starts_with(&self.root) || path == self.root { return false; }
        if is_dir {
            let d = self.directory(path);
            d.ignored || d.tagged
        } else {
            self.directory(path.parent().unwrap()).matches(path, false)
        }
    }

    pub fn watches(&self, path: &Path) -> bool {
        if crate::paths::relative_path(path, &self.root).is_some_and(|path| crate::paths::same_path(path, Path::new(".git/info/exclude"))) { return true; }
        let Some(parent) = path.parent() else { return false };
        let is_dir = std::fs::symlink_metadata(path).map_or(true, |m| m.is_dir());
        if crate::paths::relative_path(path, &self.root).and_then(crate::paths::repo_key).is_some_and(|p| self.included(&p, is_dir)) {
            return true;
        }
        match path.file_name().and_then(|n| n.to_str()) {
            Some(TAG) if parent == self.root => true,
            Some(TAG) => parent.parent().is_some_and(|p| !self.directory(p).matches(parent, true)),
            Some(".gitignore" | ".ignore") => !self.ignored(parent, true),
            _ => !self.ignored(path, is_dir),
        }
    }
}

fn add_line(builder: &mut GitignoreBuilder, origins: &mut HashMap<String, Origin>, source: &Arc<str>, line: usize, pattern: &str) {
    if !pattern.is_empty() && !pattern.starts_with('#') && builder.add_line(None, pattern).is_ok() {
        origins.insert(pattern.trim_end_matches(' ').into(), Origin { source: source.clone(), line });
    }
}

fn add_file(builder: &mut GitignoreBuilder, origins: &mut HashMap<String, Origin>, root: &Path, path: &Path) {
    let Ok(f) = super::header::scan(path) else { return };
    if !f.metadata().is_ok_and(|m| m.is_file() && m.len() <= 100 * 1024 * 1024) { return; }
    let mut input = BufReader::new(f);
    let mut bytes = Vec::new();
    let mut line = 1;
    let source = Arc::from(crate::paths::repo_key(path.strip_prefix(root).unwrap()).unwrap_or_default());
    while input.read_until(b'\n', &mut bytes).is_ok_and(|n| n != 0) {
        if let Ok(s) = std::str::from_utf8(&bytes) {
            let s = if line == 1 { s.trim_start_matches('\u{feff}') } else { s };
            add_line(builder, origins, &source, line, s.trim_end_matches(['\n', '\r']));
        }
        line += 1;
        bytes.clear();
    }
}
