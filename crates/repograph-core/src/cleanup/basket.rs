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
    repo.disk(&path)?;
    if matches!(patch.cleanup, Change::Set(Some(Cleanup::ToClean))) {
        let f = repo
            .file(&path)
            .filter(|f| f.kind.media())
            .ok_or_else(|| missing(&*path))?;
        let meta = c.assets.get(path.as_ref());
        let approved = meta.is_some_and(|m| m.status == AssetStatus::Approved)
            || matches!(patch.status, Change::Set(AssetStatus::Approved));
        let disclosed = meta
            .and_then(|m| m.provenance.as_ref())
            .is_some_and(|p| p.steam_ai_disclose)
            || matches!(&patch.provenance,Change::Set(Some(p)) if p.steam_ai_disclose);
        let reasons = super::protection::evaluate(
            refs.usage(&path).used,
            repo.zone(f.zone).map(|(_, z)| z.role),
            approved,
            disclosed,
        );
        if !reasons.is_empty() {
            return Err(DomainError::Protected(reasons).into());
        }
        super::disk::ordinary(&repo.root, &repo.settings, &path)?;
    }
    c.patch_asset(&repo.root, &repo.settings.config.scan, &path, patch)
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
                Ok(DomainError::Protected(reasons)) => result.rejected.push(RejectedAsset {
                    path: p.into_owned(),
                    reasons,
                }),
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
