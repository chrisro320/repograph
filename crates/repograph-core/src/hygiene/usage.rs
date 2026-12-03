use crate::{api::Orphan, refs::index::RefIndex, scan::Repo};
pub(super) fn orphans(repo: &Repo, refs: &RefIndex) -> Vec<Orphan> {
    repo.files
        .iter()
        .filter(|f| f.kind.media())
        .filter_map(|f| {
            let u = refs.usage(&f.path);
            let z = repo.zone(f.zone);
            (!u.used).then(|| Orphan {
                path: f.path.clone(),
                kind: f.kind,
                size: f.size,
                zone: z.map(|(id, _)| id.into()),
                role: z.map(|(_, z)| z.role),
                via_dir: u.via_dir,
                ephemeral_refs: u.ephemeral_refs,
                noise: f.noise,
            })
        })
        .collect()
}
