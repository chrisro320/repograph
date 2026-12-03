use crate::{api::SizeEntry, scan::Repo};
pub(super) fn hotspots(repo: &Repo) -> Vec<SizeEntry> {
    let mut dirs: Vec<_> = repo.dirs.iter().filter(|(p, _)| !p.is_empty()).collect();
    dirs.sort_unstable_by(|(a, x), (b, y)| y.bytes.cmp(&x.bytes).then(a.cmp(b)));
    dirs.into_iter()
        .take(30)
        .map(|(p, dir)| {
            let zone = repo.zone(repo.settings.config.owner(p).map(|(i, _)| i));
            SizeEntry {
                path: p.clone(),
                bytes: dir.bytes,
                files: dir.files,
                zone: zone.map(|(id, _)| id.into()),
                role: zone.map(|(_, z)| z.role),
            }
        })
        .collect()
}
