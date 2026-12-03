use crate::{api::BrokenRef, refs::index::RefIndex, scan::Repo};
pub(super) fn broken(repo: &Repo, refs: &RefIndex) -> Vec<BrokenRef> {
    refs.iter()
        .filter(|r| r.broken)
        .map(|r| {
            let f = repo.file(&r.from).expect("indexed source");
            BrokenRef {
                reference: r.clone(),
                source_zone: repo.zone(f.zone).map(|(id, _)| id.into()),
                source_noise: f.noise,
            }
        })
        .collect()
}
