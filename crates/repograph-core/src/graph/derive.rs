use super::{ModuleKind, ModuleNode, rows::Row};
use crate::{
    paths::{below, name, parent, parents},
    refs::deps::managed,
    scan::Repo,
};
use std::{
    cmp::Reverse,
    collections::{BTreeMap, HashMap},
    sync::Arc,
};

const MIN: usize = 10;
const MAX: usize = 25;
fn display(p: &str) -> &str {
    if p.is_empty() { "." } else { p }
}
fn indexed_dir(path: &str) -> &str {
    if path == "." { "" } else { path }
}
pub(super) fn under(p: &str, root: &str) -> bool {
    root == "." || below(p, root)
}

#[derive(Default)]
struct Density {
    internal: usize,
    crossing: bool,
}
pub(super) struct Derivation {
    pub repo: Arc<Repo>,
    density: HashMap<Box<str>, Density>,
    files: usize,
    refs: usize,
}
#[derive(Clone)]
pub(super) struct Bucket {
    pub kind: ModuleKind,
    pub id: String,
    pub label: String,
    pub paths: Vec<String>,
    pub members: Vec<usize>,
    pub folded: Vec<Bucket>,
}
impl Bucket {
    pub fn node(&self, repo: &Repo, context: bool) -> ModuleNode {
        let mut kinds = BTreeMap::new();
        for &i in &self.members {
            *kinds.entry(repo.files[i].kind.as_str()).or_default() += 1;
        }
        let drill = match self.kind {
            ModuleKind::Dir => self.members.iter().any(|&i| parent(&repo.files[i].path) != self.id),
            ModuleKind::Group | ModuleKind::Rest => {
                self.paths.len() > 1 || self.paths.iter().any(|p| repo.dirs.contains_key(indexed_dir(p)))
            }
            ModuleKind::Loose => false,
        };
        ModuleNode {
            id: self.id.clone(),
            kind: self.kind,
            label: self.label.clone(),
            paths: self.paths.clone(),
            files: self.members.len(),
            kinds,
            layer: 0,
            order: 0,
            cycle: None,
            drill,
            context,
        }
    }
}

fn fold(parts: &mut Vec<Bucket>, keep: usize, anchor: &str) {
    let mut folded = parts.split_off(keep);
    let mut paths = Vec::new();
    let mut members = Vec::new();
    let id = format!("rest:{anchor}");
    for b in &mut folded {
        if b.id == id {
            b.id = format!("rest:{}", b.paths[0]);
        }
        paths.extend(b.paths.iter().cloned());
        members.extend_from_slice(&b.members);
    }
    paths.sort_unstable();
    members.sort_unstable();
    parts.push(Bucket { kind: ModuleKind::Rest, id, label: anchor.into(), paths, members, folded });
}
fn bound(parts: &mut Vec<Bucket>, parent: Option<&str>) {
    if parts.len() <= MAX {
        return;
    }
    parts.sort_by(|a, b| {
        (a.kind != ModuleKind::Group, Reverse(a.members.len()), &a.id).cmp(&(
            b.kind != ModuleKind::Group,
            Reverse(b.members.len()),
            &b.id,
        ))
    });
    let anchor = parent.unwrap_or(&parts[MAX - 1].paths[0]).to_owned();
    fold(parts, MAX - 1, &anchor);
}
impl Derivation {
    pub fn new<'a>(repo: Arc<Repo>, rows: impl Iterator<Item = Row<'a>>) -> Self {
        let mut density: HashMap<&str, Density> = HashMap::new();
        let mut refs = 0;
        for row in rows {
            refs += 1;
            for p in parents(&row.source.path).take_while(|p| !p.is_empty()) {
                let d = density.entry(p).or_default();
                if below(row.target, p) {
                    d.internal += 1;
                } else {
                    d.crossing = true;
                }
            }
            for p in std::iter::once(row.target)
                .chain(parents(row.target))
                .take_while(|p| !p.is_empty() && !below(&row.source.path, p))
            {
                density.entry(p).or_default().crossing = true;
            }
        }
        Self { repo, density: density.into_iter().map(|(p, d)| (p.into(), d)).collect(), files: 0, refs }
    }
    pub fn top(&mut self) -> Vec<Bucket> {
        let cfg = &self.repo.settings.config.modules;
        let mut buckets: Vec<_> = cfg
            .groups
            .iter()
            .map(|g| Bucket {
                kind: ModuleKind::Group,
                id: format!("group:{}", g.id),
                label: g.label.clone(),
                paths: g.paths.clone(),
                members: Vec::new(),
                folded: Vec::new(),
            })
            .collect();
        let owners: HashMap<_, _> = cfg
            .groups
            .iter()
            .enumerate()
            .flat_map(|(i, g)| g.paths.iter().map(move |p| (p.as_str(), i)))
            .collect();
        let mut auto = Vec::new();
        for f in &self.repo.files {
            if !managed(&self.repo, f) {
                continue;
            }
            self.files += 1;
            let owner = (!owners.is_empty())
                .then(|| {
                    std::iter::once(f.path.as_ref())
                        .chain(parents(&f.path))
                        .find_map(|p| owners.get(display(p)))
                })
                .flatten();
            match owner {
                Some(&i) => buckets[i].members.push(f.ordinal),
                None => auto.push(f.ordinal),
            }
        }
        buckets.retain(|b| !b.members.is_empty());
        buckets.extend(self.children("", &auto, MAX.saturating_sub(buckets.len()).max(1)));
        bound(&mut buckets, Some("."));
        self.refine(buckets)
    }
    fn directory(&self, base: &str, members: Vec<usize>) -> Bucket {
        let first = &self.repo.files[members[0]].path;
        let last = &self.repo.files[*members.last().unwrap()].path;
        let mut p = parent(first);
        while p.len() > base.len() && !below(last, p) {
            p = parent(p);
        }
        Bucket {
            kind: ModuleKind::Dir,
            id: p.into(),
            label: name(p).into(),
            paths: vec![p.into()],
            members,
            folded: Vec::new(),
        }
    }
    fn children(&self, p: &str, members: &[usize], cap: usize) -> Vec<Bucket> {
        let mut by_dir: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
        let mut loose = Vec::new();
        let start = p.len() + usize::from(!p.is_empty());
        for &i in members {
            let path = self.repo.files[i].path.as_ref();
            if let Some(n) = path[start..].find('/') {
                by_dir.entry(&path[..start + n]).or_default().push(i);
            } else {
                loose.push(i);
            }
        }
        let mut parts: Vec<_> = by_dir.into_iter().map(|(dir, files)| self.directory(dir, files)).collect();
        let rank = |b: &Bucket| {
            (Reverse(self.density.get(b.id.as_str()).is_some_and(|d| d.crossing)), Reverse(b.members.len()))
        };
        parts.sort_by(|a, b| rank(a).cmp(&rank(b)).then_with(|| a.id.cmp(&b.id)));
        let keep = parts
            .iter()
            .take_while(|b| {
                b.members.len() * 100 >= self.files
                    || self.density.get(b.id.as_str()).is_some_and(|d| d.crossing)
            })
            .count();
        let slots = cap.saturating_sub(usize::from(!loose.is_empty()));
        let keep = keep.max(
            (MIN.saturating_sub(MAX.saturating_sub(cap) + 1 + usize::from(!loose.is_empty())))
                .min(parts.len()),
        );
        let keep = if parts.len() > slots {
            keep.min(slots.saturating_sub(1))
        } else if parts.len() - keep > 1 {
            keep
        } else {
            parts.len()
        };
        if keep < parts.len() {
            fold(&mut parts, keep, display(p));
        }
        if !loose.is_empty() {
            let paths = loose.iter().map(|&i| self.repo.files[i].path.to_string()).collect();
            parts.push(Bucket {
                id: format!("loose:{}", display(p)),
                label: display(p).into(),
                kind: ModuleKind::Loose,
                paths,
                members: loose,
                folded: Vec::new(),
            });
        }
        parts
    }
    fn refine(&self, mut parts: Vec<Bucket>) -> Vec<Bucket> {
        while parts.len() < MIN {
            let mut candidates: Vec<_> = parts
                .iter()
                .enumerate()
                .filter(|(_, b)| b.kind == ModuleKind::Dir)
                .map(|(i, b)| {
                    let score = b.members.len() as u128 * self.refs.max(1) as u128
                        + self.density.get(b.id.as_str()).map_or(0, |d| d.internal) as u128
                            * self.files as u128;
                    (Reverse(score), b.id.as_str(), i)
                })
                .collect();
            candidates.sort_unstable();
            let Some((i, children)) = candidates.into_iter().find_map(|(_, _, i)| {
                let b = &parts[i];
                let children = self.children(&b.id, &b.members, MAX + 1 - parts.len());
                (children.len() > 1 && parts.len() - 1 + children.len() <= MAX).then_some((i, children))
            }) else {
                break;
            };
            parts.swap_remove(i);
            parts.extend(children);
        }
        parts.sort_by(|a, b| a.id.cmp(&b.id));
        parts
    }
    pub fn inside(&self, b: &Bucket) -> Vec<Bucket> {
        if b.members.is_empty() {
            return Vec::new();
        }
        if !b.folded.is_empty() {
            let mut parts = b.folded.clone();
            bound(&mut parts, None);
            return self.refine(parts);
        }
        let mut base = if b.kind == ModuleKind::Dir {
            b.id.as_str()
        } else {
            parent(&self.repo.files[b.members[0]].path)
        };
        let last = &self.repo.files[*b.members.last().unwrap()].path;
        while !below(last, base) {
            base = parent(base);
        }
        let mut parts = self.refine(self.children(base, &b.members, MAX));
        if b.kind == ModuleKind::Group {
            for part in &mut parts {
                if matches!(part.kind, ModuleKind::Loose | ModuleKind::Rest) {
                    part.id.push('@');
                    part.id.push_str(&b.id);
                }
            }
        }
        parts
    }
}

pub(super) struct Owners {
    files: HashMap<Arc<str>, usize>,
    dirs: HashMap<Arc<str>, (Option<usize>, usize)>,
    prefixes: HashMap<Arc<str>, usize>,
}
impl Owners {
    pub fn new(repo: &Repo, buckets: &[Bucket]) -> Self {
        let mut files = HashMap::new();
        let mut dirs = HashMap::new();
        let mut prefixes = HashMap::new();
        for (n, b) in buckets.iter().enumerate() {
            for p in &b.paths {
                if let Some((key, _)) = repo.dirs.get_key_value(indexed_dir(p)) {
                    prefixes.entry(key.clone()).or_insert(n);
                }
            }
            for &i in &b.members {
                let p = repo.files[i].path.as_ref();
                files.insert(repo.files[i].path.clone(), n);
                for dir in parents(p) {
                    let (owner, count) = if let Some(owner) = dirs.get_mut(dir) {
                        owner
                    } else {
                        let key = repo.dirs.get_key_value(dir).expect("indexed ancestor").0;
                        dirs.entry(key.clone()).or_insert((Some(n), 0))
                    };
                    *count += 1;
                    if *owner != Some(n) {
                        *owner = None;
                    }
                }
            }
        }
        Self { files, dirs, prefixes }
    }
    pub fn file_count(&self, dir: &str) -> usize {
        self.dirs.get(dir).map_or(0, |&(_, n)| n)
    }
    pub fn has_file(&self, path: &str) -> bool {
        self.files.contains_key(path)
    }
    pub fn get(&self, p: &str) -> Option<usize> {
        if let Some(&n) = self.files.get(p) {
            return Some(n);
        }
        if let Some(&(owner, _)) = self.dirs.get(p) {
            return owner;
        }
        std::iter::once(p).chain(parents(p)).find_map(|p| self.prefixes.get(p).copied())
    }
}
