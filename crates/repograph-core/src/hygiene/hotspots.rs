use crate::{api::SizeEntry, paths::parents, scan::Repo};
use std::{collections::HashMap, sync::Arc};

const LIMIT: usize = 30;

pub(super) fn hotspots(repo: &Repo) -> Vec<SizeEntry> {
    let mut managed: HashMap<&str, (u64, usize)> = HashMap::new();
    for f in repo.files.iter().filter(|f| !f.noise) {
        for dir in parents(&f.path).filter(|p| !p.is_empty()) {
            let total = managed.entry(dir).or_default();
            total.0 += f.size;
            total.1 += 1;
        }
    }
    let owner = |p: &str| repo.settings.config.owner(p).map(|(i, _)| i);
    let noise = |p: &str| repo.settings.noise(p, true, owner(p));
    let mut managed: Vec<_> = managed.into_iter().map(|(p, (bytes, files))| (p, bytes, files, false)).collect();
    let mut noisy: Vec<_> = repo.dirs.iter()
        .filter(|(p, _)| !p.is_empty() && noise(p) && parents(p).all(|q| q.is_empty() || !noise(q)))
        .map(|(p, dir)| (p.as_ref(), dir.bytes, dir.files, true))
        .collect();
    let rank = |a: &(&str, u64, usize, bool), b: &(&str, u64, usize, bool)| b.1.cmp(&a.1).then(a.0.cmp(b.0));
    for list in [&mut managed, &mut noisy] {
        list.sort_unstable_by(rank);
        list.truncate(LIMIT);
    }
    managed.append(&mut noisy);
    managed.sort_unstable_by(rank);
    managed.into_iter()
        .map(|(p, bytes, files, noise)| {
            let zone = repo.zone(owner(p));
            SizeEntry {
                path: Arc::from(p),
                bytes,
                files,
                zone: zone.map(|(id, _)| id.into()),
                role: zone.map(|(_, z)| z.role),
                noise,
            }
        })
        .collect()
}
