use super::{
    ModuleKind, ModuleNode,
    rows::{Row, from_refs},
};
use crate::{
    i18n::LocalizedText,
    paths::{below, name, parent, parents},
    refs::{deps::managed, index::RefIndex},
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
    crossing: usize,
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
    pub label: LocalizedText,
    pub paths: Vec<String>,
    pub members: Vec<usize>,
    sibling_parent: Option<Box<str>>,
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
            label: self.label.to_string(),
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
    parts.push(Bucket {
        kind: ModuleKind::Rest,
        id,
        label: anchor.into(),
        paths,
        members,
        folded,
        sibling_parent: None,
    });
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
                    d.crossing += 1;
                }
            }
            for p in std::iter::once(row.target)
                .chain(parents(row.target))
                .take_while(|p| !p.is_empty() && !below(&row.source.path, p))
            {
                density.entry(p).or_default().crossing += 1;
            }
        }
        Self { repo, density: density.into_iter().map(|(p, d)| (p.into(), d)).collect(), files: 0, refs }
    }
    pub fn top(&mut self, index: &RefIndex) -> Vec<Bucket> {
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
                sibling_parent: None,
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
        buckets.extend(self.children("", &auto, buckets.len(), true));
        bound(&mut buckets, Some("."));
        self.refine(buckets, self.refs, index)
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
            sibling_parent: Some(display(parent(base)).into()),
            folded: Vec::new(),
        }
    }
    fn children(&self, p: &str, members: &[usize], outside: usize, bound_initial: bool) -> Vec<Bucket> {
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
            (
                Reverse(self.density.get(b.id.as_str()).is_some_and(|d| d.crossing != 0)),
                Reverse(b.members.len()),
            )
        };
        parts.sort_by(|a, b| rank(a).cmp(&rank(b)).then_with(|| a.id.cmp(&b.id)));
        let keep = parts
            .iter()
            .take_while(|b| {
                b.members.len() * 100 >= self.files
                    || self.density.get(b.id.as_str()).is_some_and(|d| d.crossing != 0)
            })
            .count();
        let slots = MAX.saturating_sub(outside + usize::from(!loose.is_empty()));
        let keep =
            keep.max(MIN.saturating_sub(outside + 1 + usize::from(!loose.is_empty())).min(parts.len()));
        let keep = if bound_initial && parts.len() > slots {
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
                sibling_parent: None,
                folded: Vec::new(),
            });
        }
        parts
    }
    fn tiny(&self, b: &Bucket) -> bool {
        b.kind == ModuleKind::Dir
            && b.members.len() * 100 < self.files
            && self.density.get(b.id.as_str()).is_none_or(|d| d.crossing == 0)
    }

    fn reclaimable(&self, parts: &[Bucket]) -> Vec<(String, Vec<usize>)> {
        let mut sets: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
        for (i, b) in parts.iter().enumerate() {
            if self.tiny(b) {
                if let Some(p) = b.sibling_parent.as_deref() {
                    sets.entry(p).or_default().push(i);
                }
            } else if b.kind == ModuleKind::Rest && b.id.strip_prefix("rest:") == Some(b.label.get()) {
                sets.entry(b.label.get()).or_default().push(i);
            }
        }
        sets.into_iter().filter(|(_, v)| v.len() > 1).map(|(p, v)| (p.into(), v)).collect()
    }

    fn reclaim(
        parts: &mut Vec<Bucket>,
        chosen: usize,
        groups: &[(String, Vec<usize>)],
        children: Vec<Bucket>,
    ) {
        let mut nodes: Vec<_> = std::mem::take(parts).into_iter().map(Some).collect();
        nodes[chosen].take();
        for (p, group) in groups {
            let mut siblings = Vec::new();
            for &i in group {
                let b = nodes[i].take().expect("distinct siblings");
                if b.kind == ModuleKind::Rest {
                    siblings.extend(b.folded);
                } else {
                    siblings.push(b);
                }
            }
            fold(&mut siblings, 0, p);
            parts.extend(siblings);
        }
        parts.extend(nodes.into_iter().flatten());
        parts.extend(children);
    }
    fn full_directory(&self, b: &Bucket) -> bool {
        b.kind == ModuleKind::Dir
            && (self.repo.settings.config.modules.groups.is_empty()
                || self.repo.dirs.get(b.id.as_str()).is_some_and(|d| d.files == b.members.len()))
    }

    fn contains_target(&self, b: &Bucket, target: &str) -> bool {
        if let Some(f) = self.repo.file(target) {
            return b.members.binary_search(&f.ordinal).is_ok();
        }
        let prefix = if target.is_empty() { String::new() } else { format!("{target}/") };
        let files = &self.repo.files;
        let start = files.partition_point(|f| f.path.as_ref() < prefix.as_str());
        let mut managed_files = files[start..]
            .iter()
            .take_while(|f| f.path.starts_with(&prefix))
            .filter(|f| managed(&self.repo, f))
            .peekable();
        if managed_files.peek().is_none() {
            return b.paths.iter().any(|p| under(target, p));
        }
        managed_files.all(|f| b.members.binary_search(&f.ordinal).is_ok())
    }

    fn internal_rows(&self, b: &Bucket, index: &RefIndex) -> usize {
        if self.full_directory(b) {
            return self.density.get(b.id.as_str()).map_or(0, |d| d.internal);
        }
        let mut directories = HashMap::new();
        let outbound = b.members.iter().flat_map(|&i| index.outbound_file(&self.repo.files[i].path));
        from_refs(&self.repo, outbound)
            .filter(|row| {
                if let Some(f) = self.repo.file(row.target) {
                    return b.members.binary_search(&f.ordinal).is_ok();
                }
                *directories.entry(row.target).or_insert_with(|| self.contains_target(b, row.target))
            })
            .count()
    }
    fn touching_rows(&self, b: &Bucket, index: &RefIndex) -> usize {
        if self.full_directory(b) {
            return self.density.get(b.id.as_str()).map_or(0, |d| d.internal + d.crossing);
        }
        let outbound = b.members.iter().flat_map(|&i| index.outbound_file(&self.repo.files[i].path));
        let prefix = format!("{}/", b.id);
        let incoming: usize = std::iter::once(b.id.as_str())
            .chain(index.target_paths(&prefix))
            .filter(|p| self.contains_target(b, p))
            .map(|p| {
                from_refs(&self.repo, index.exact(p).map(|(r, _)| r))
                    .filter(|row| b.members.binary_search(&row.source.ordinal).is_err())
                    .count()
            })
            .sum();
        from_refs(&self.repo, outbound).count() + incoming
    }

    fn partial_split(
        &self,
        mut children: Vec<Bucket>,
        slots: usize,
        parent: &str,
        index: &RefIndex,
    ) -> Vec<Bucket> {
        if let Some(i) = children.iter().position(|b| b.kind == ModuleKind::Rest) {
            let folded = children.swap_remove(i);
            children.extend(folded.folded);
        }
        let mut ranked: Vec<_> = children
            .into_iter()
            .map(|b| {
                let dir = b.kind == ModuleKind::Dir;
                let rows = if dir { self.touching_rows(&b, index) } else { 0 };
                ((!dir, Reverse(rows), Reverse(b.members.len())), b)
            })
            .collect();
        ranked.sort_unstable_by(|(ra, a), (rb, b)| ra.cmp(rb).then_with(|| a.id.cmp(&b.id)));
        let mut children: Vec<_> = ranked.into_iter().map(|(_, b)| b).collect();
        fold(&mut children, slots - 1, parent);
        children
    }

    fn refine(&self, mut parts: Vec<Bucket>, population_rows: usize, index: &RefIndex) -> Vec<Bucket> {
        let mut counts = HashMap::new();
        loop {
            let mut candidates: Vec<_> = parts
                .iter()
                .enumerate()
                .filter(|(_, b)| b.kind == ModuleKind::Dir)
                .filter_map(|(i, b)| {
                    let internal = if let Some(&n) = counts.get(b.id.as_str()) {
                        n
                    } else {
                        let n = self.internal_rows(b, index);
                        counts.insert(b.id.clone(), n);
                        n
                    };
                    (parts.len() < MIN || internal > population_rows / 8).then_some((
                        Reverse(internal),
                        Reverse(b.members.len()),
                        b.id.as_str(),
                        i,
                    ))
                })
                .collect();
            candidates.sort_unstable();
            let mut reclaimable = None;
            let mut split = None;
            for (_, _, _, i) in candidates {
                let b = &parts[i];
                let outside = parts.len() - 1;
                let children = self.children(&b.id, &b.members, outside, false);
                if children.len() < 2 {
                    continue;
                }
                let need = (outside + children.len()).saturating_sub(MAX);
                if need == 0 {
                    split = Some((i, Vec::new(), children));
                    break;
                }
                let groups = reclaimable.get_or_insert_with(|| self.reclaimable(&parts));
                let mut reclaimed = 0;
                let mut used = Vec::new();
                for (p, indices) in groups.iter().filter(|(_, ids)| !ids.contains(&i)) {
                    reclaimed += indices.len() - 1;
                    used.push((p.clone(), indices.clone()));
                    if reclaimed >= need {
                        break;
                    }
                }
                if reclaimed >= need {
                    split = Some((i, used, children));
                    break;
                }
                let slots = MAX + reclaimed - outside;
                if slots >= 2 {
                    split = Some((i, used, self.partial_split(children, slots, &b.id, index)));
                    break;
                }
            }
            let Some((i, groups, children)) = split else {
                break;
            };
            if groups.is_empty() {
                parts.swap_remove(i);
                parts.extend(children);
            } else {
                Self::reclaim(&mut parts, i, &groups, children);
            }
        }
        parts.sort_by(|a, b| a.id.cmp(&b.id));
        parts
    }
    pub fn inside(&self, b: &Bucket, index: &RefIndex) -> Vec<Bucket> {
        if b.members.is_empty() {
            return Vec::new();
        }
        if !b.folded.is_empty() {
            let mut parts = b.folded.clone();
            bound(&mut parts, None);
            return self.refine_inside(b, parts, index);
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
        let mut children = self.children(base, &b.members, 0, false);
        if children.len() > MAX {
            children = self.partial_split(children, MAX, display(base), index);
        }
        self.refine_inside(b, children, index)
    }

    fn refine_inside(&self, b: &Bucket, children: Vec<Bucket>, index: &RefIndex) -> Vec<Bucket> {
        let mut parts = self.refine(children, self.internal_rows(b, index), index);
        let scope = match b.kind {
            ModuleKind::Group => Some(b.id.as_str()),
            ModuleKind::Rest => b.id.rfind("@group:").map(|i| &b.id[i + 1..]),
            _ => None,
        };
        if let Some(scope) = scope {
            for part in &mut parts {
                if matches!(part.kind, ModuleKind::Loose | ModuleKind::Rest) {
                    part.id.push('@');
                    part.id.push_str(scope);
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
