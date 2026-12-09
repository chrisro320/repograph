use super::{
    Impact, ImpactGroup, ImpactHop, ImpactItem, ImpactLine, ModuleKind,
    derive::{Bucket, Derivation, Owners},
    rows,
};
use crate::{
    api::{RefKind, TargetType},
    error::missing,
    paths::{below, parent},
    refs::{
        deps::{dependency_with, managed},
        index::RefIndex,
    },
    scan::Repo,
};
use std::{
    cmp::Reverse,
    collections::{BTreeMap, HashMap},
    sync::Arc,
    time::{Duration, Instant},
};

struct Budget {
    until: Instant,
    rows: usize,
}
impl Budget {
    fn visit(&mut self) -> bool {
        if self.rows == 0 || Instant::now() >= self.until {
            return false;
        }
        self.rows -= 1;
        true
    }
}
#[derive(Default)]
struct Target<'a> {
    exact: bool,
    packages: Vec<&'a Arc<str>>,
}
impl<'a> Target<'a> {
    fn add_file(keys: &mut BTreeMap<&'a str, Self>, file: &'a Arc<str>) {
        keys.entry(file).or_default().exact = true;
        let via = &mut keys.entry(parent(file)).or_default().packages;
        if via.len() < 3 {
            via.push(file);
        }
    }
}
struct Walk<'a> {
    repo: &'a Repo,
    refs: &'a RefIndex,
    path: &'a str,
    include_noise: bool,
    missing: Option<&'a str>,
}
impl Walk<'_> {
    fn hop(
        &self,
        keys: BTreeMap<&str, Target<'_>>,
        previous: &HashMap<usize, ImpactItem>,
        budget: &mut Budget,
    ) -> (HashMap<usize, ImpactItem>, bool) {
        let mut items = HashMap::new();
        for (target, key) in keys {
            let mut last = None;
            for (r, _) in self.refs.exact(target) {
                if !budget.visit() {
                    return (items, false);
                }
                let package = !key.packages.is_empty()
                    && matches!(r.kind, RefKind::Extractor(_))
                    && r.target_type == TargetType::Dir;
                if (!key.exact && !package) || below(&r.from, self.path) {
                    continue;
                }
                let Some(src) = dependency_with(self.repo, r, self.include_noise, self.missing) else {
                    continue;
                };
                if last == Some((src.ordinal, r.line)) || previous.contains_key(&src.ordinal) {
                    continue;
                }
                last = Some((src.ordinal, r.line));
                let item = items.entry(src.ordinal).or_insert_with(|| ImpactItem {
                    path: src.path.clone(),
                    kind: src.kind,
                    refs: 0,
                    lines: Vec::new(),
                    via: Vec::new(),
                });
                item.refs += 1;
                if let Err(n) = item.lines.binary_search_by_key(&r.line, |l| l.line)
                    && n < 3
                {
                    item.lines.insert(
                        n,
                        ImpactLine { line: r.line, kind: r.kind.clone(), target: r.target.clone().unwrap() },
                    );
                    item.lines.truncate(3);
                }
                if !previous.is_empty() {
                    let mut via = |p: &Arc<str>| {
                        if let Err(n) = item.via.binary_search(p)
                            && n < 3
                        {
                            item.via.insert(n, p.clone());
                            item.via.truncate(3);
                        }
                    };
                    if key.exact {
                        via(r.target.as_ref().unwrap());
                    }
                    if package {
                        for p in &key.packages {
                            via(p);
                        }
                    }
                }
            }
        }
        (items, true)
    }
}
fn group(
    items: HashMap<usize, ImpactItem>,
    complete: bool,
    buckets: &[Bucket],
    owners: &Owners<'_>,
) -> ImpactHop {
    let mut groups: BTreeMap<String, ImpactGroup> = BTreeMap::new();
    let files = items.len();
    let mut refs = 0;
    for (_, item) in items {
        let bucket = owners.get(&item.path).map(|i| &buckets[i]);
        let (id, label, kind) = bucket.map_or_else(
            || {
                item.path
                    .split_once('/')
                    .map_or(("loose:.", ".", ModuleKind::Loose), |(dir, _)| (dir, dir, ModuleKind::Dir))
            },
            |b| (b.id.as_str(), b.label.as_str(), b.kind),
        );
        let group = groups.entry(id.to_owned()).or_insert_with(|| ImpactGroup {
            module: id.into(),
            label: label.into(),
            kind,
            files: 0,
            refs: 0,
            items: Vec::new(),
        });
        group.files += 1;
        group.refs += item.refs;
        refs += item.refs;
        let pos = group
            .items
            .partition_point(|other| (Reverse(other.refs), &other.path) < (Reverse(item.refs), &item.path));
        if pos < 30 {
            group.items.insert(pos, item);
            group.items.truncate(30);
        }
    }
    let mut groups: Vec<_> = groups.into_values().collect();
    groups.sort_by(|a, b| (Reverse(a.files), &a.module).cmp(&(Reverse(b.files), &b.module)));
    ImpactHop { files, refs, groups, complete }
}
pub fn impact(repo: &Repo, refs: &RefIndex, path: &str, include_noise: bool) -> anyhow::Result<Impact> {
    limited(repo, refs, path, include_noise, 200_000, Duration::from_millis(250))
}
pub(super) fn limited(
    repo: &Repo,
    refs: &RefIndex,
    path: &str,
    include_noise: bool,
    rows: usize,
    duration: Duration,
) -> anyhow::Result<Impact> {
    let mut budget = Budget { until: Instant::now() + duration, rows };
    let mut keys = BTreeMap::new();
    let mut files = 0;
    let ty = if let Some(f) = repo.file(path) {
        Target::add_file(&mut keys, &f.path);
        files = 1;
        TargetType::File
    } else if repo.dirs.contains_key(path) || path.is_empty() {
        keys.entry(path).or_default().exact = true;
        for f in &repo.files {
            if below(&f.path, path) && managed(repo, f) {
                Target::add_file(&mut keys, &f.path);
                files += 1;
            }
        }
        for dir in repo.dirs.keys() {
            if below(dir, path) {
                keys.entry(dir).or_default().exact = true;
            }
        }
        TargetType::Dir
    } else {
        if refs.exact(path).next().is_none() {
            return Err(missing("找不到這個路徑，也沒有檔案引用它。"));
        }
        keys.entry(path).or_default().exact = true;
        TargetType::Missing
    };
    let walk = Walk { repo, refs, path, include_noise, missing: (ty == TargetType::Missing).then_some(path) };
    let (direct, done) = walk.hop(keys, &HashMap::new(), &mut budget);
    let (second, done2) = if done {
        let mut keys = BTreeMap::new();
        let mut ordinals: Vec<_> = direct.keys().copied().collect();
        ordinals.sort_unstable();
        for i in ordinals {
            Target::add_file(&mut keys, &repo.files[i].path);
        }
        walk.hop(keys, &direct, &mut budget)
    } else {
        (HashMap::new(), false)
    };
    if direct.is_empty() {
        return Ok(Impact {
            path: path.into(),
            ty,
            files,
            direct: ImpactHop { complete: done, ..Default::default() },
            second: ImpactHop { complete: done2, ..Default::default() },
        });
    }
    let buckets = Derivation::new(repo, rows::rows(repo, refs)).top();
    let owners = Owners::new(repo, &buckets);
    Ok(Impact {
        path: path.into(),
        ty,
        files,
        direct: group(direct, done, &buckets, &owners),
        second: group(second, done2, &buckets, &owners),
    })
}
