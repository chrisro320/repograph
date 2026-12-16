use crate::{
    api::*,
    catalog::Edit,
    error::{DomainError, missing},
    paths::normalize,
    refs::index::RefIndex,
    scan::Repo,
};
use anyhow::Result;
use std::collections::HashSet;
pub fn patch_one<'a>(
    repo: &Repo,
    refs: &RefIndex,
    c: &'a mut CatalogFile,
    path: &str,
    patch: &AssetMetaPatch,
) -> Result<Edit<&'a AssetMeta>> {
    let path = normalize(path)?;
    if repo.file(&path).is_some_and(|f| f.is_linked()) {
        if !matches!(patch.cleanup, Change::Keep) {
            return Err(DomainError::BadPath(path.into_owned()).into());
        }
    } else {
        repo.disk(&path)?;
    }
    if matches!(patch.cleanup, Change::Set(Some(Cleanup::ToClean))) {
        let f = repo
            .file(&path)
            .filter(|f| f.kind.media())
            .ok_or_else(|| missing(&*path))?;
        let meta = c.assets.get(path.as_ref());
        let reasons = super::protection::reasons(repo, refs, f, meta, Some(patch), || {
            repo.live_hash(&path).ok()
        });
        if !reasons.is_empty() && !patch.allow_protected {
            return Err(DomainError::Protected(reasons).into());
        }
        super::disk::ordinary(&repo.root, &repo.settings, &path)?;
    }
    c.patch_asset(repo, &path, patch)
}
pub fn patch_many(
    repo: &Repo,
    refs: &RefIndex,
    c: &mut CatalogFile,
    input: &BulkAssetPatch,
) -> Result<Edit<BulkAssetResult>> {
    let mut result = BulkAssetResult::default();
    let mut seen = HashSet::new();
    let mut changed = false;
    for raw in &input.paths {
        let p = normalize(raw)?;
        if !seen.insert(p.clone()) {
            continue;
        }
        match patch_one(repo, refs, c, &p, &input.patch) {
            Ok(edit) => {
                changed |= edit.changed;
                result.updated.push(p.into_owned());
            }
            Err(e) => match e.downcast::<DomainError>() {
                Ok(DomainError::Protected(reasons)) => {
                    let zone = repo.file(&p).and_then(|f| repo.zone(f.zone));
                    result.rejected.push(RejectedAsset {
                        zone: zone.map(|(id, _)| id.into()),
                        role: zone.map(|(_, z)| z.role),
                        evidence: super::protection::evidence(repo, refs, &p),
                        path: p.into_owned(),
                        reasons,
                    })
                }
                Ok(e) => return Err(e.into()),
                Err(e) => return Err(e),
            },
        }
    }
    Ok(Edit {
        item: result,
        changed,
    })
}
