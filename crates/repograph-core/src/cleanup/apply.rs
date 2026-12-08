use super::{
    disk::{self, Dir},
    journal,
    plan::fingerprint,
    store,
};
use crate::{
    api::*, catalog::CatalogStore, config::Settings, identity::Identity, paths::normalize,
    refs::index::RefIndex, scan::Repo,
};
use anyhow::Result;
use std::{collections::HashSet, path::Path, time::SystemTime};
struct Prepared {
    item: TrashItem,
    identities: Vec<Identity>,
}
fn prepare(
    repo: &Repo,
    refs: &RefIndex,
    c: &CatalogFile,
    path: String,
    confirmed: &ConfirmedItem,
    buf: &mut [u8],
) -> Result<Result<Prepared, CleanupSkip>> {
    disk::ordinary(&repo.root, &repo.settings, &path)?;
    let skip = |reason| {
        Ok(Err(CleanupSkip {
            path: path.clone(),
            reason,
        }))
    };
    let Some(f) = repo.file(&path).filter(|f| f.kind.media()) else {
        return skip(SkipReason::Missing);
    };
    let meta = c.assets.get(&path);
    if !meta.is_some_and(|m| m.cleanup == Some(Cleanup::ToClean)) {
        return skip(SkipReason::NotInBasket);
    }
    let file = match repo.open(&path) {
        Err(e) if disk::missing(&e) => return skip(SkipReason::Missing),
        r => r?,
    };
    let (digest, id, mut size) = match fingerprint(&file, buf) {
        Err(e)
            if matches!(
                e.downcast_ref::<crate::error::DomainError>(),
                Some(crate::error::DomainError::SourceChanged(_))
            ) =>
        {
            return skip(SkipReason::Changed);
        }
        r => r?,
    };
    let reasons = super::reasons(repo, refs, f, meta, None, || {
        Some(crate::scan::ContentHash(digest))
    });
    if reasons
        .iter()
        .any(|r| !confirmed.acknowledge_reasons.contains(r))
        || super::protection::hard_refs(repo, refs, &path) > confirmed.acknowledge_hard_refs
    {
        return skip(SkipReason::Protected);
    }
    let sha256 = hex::encode(digest);
    if sha256 != confirmed.sha256 {
        return skip(SkipReason::Changed);
    }
    let sides = super::sidecars::on_disk(repo, &path)?;
    if sides.iter().any(|(p, _, _)| repo.file(p).is_none()) {
        return skip(SkipReason::Changed);
    }
    let mut ids = vec![id];
    let mut names = vec![];
    for (p, id, len) in sides {
        size += len;
        names.push(p);
        ids.push(id);
    }
    Ok(Ok(Prepared {
        item: TrashItem {
            path,
            size,
            sha256,
            sidecars: names,
            git: f.git,
            acknowledged_reasons: reasons,
        },
        identities: ids,
    }))
}
pub fn apply(
    root: &Path,
    settings: Settings,
    catalog: &CatalogStore,
    input: CleanupApplyInput,
) -> Result<CleanupApplyResult> {
    store::write(root, catalog, |trash, c, audit| {
        let repo = Repo::scan(
            root.into(),
            settings.with_catalog(root, Some(&catalog.path))?,
        )?;
        let refs = RefIndex::scan_cached(&repo)?;
        let mut out = CleanupApplyResult::default();
        let mut prep = Vec::new();
        let mut seen = HashSet::new();
        let mut buf = vec![0; 64 * 1024];
        for entry in &input.items {
            let path = normalize(&entry.path)?;
            if !seen.insert(path.clone()) {
                continue;
            }
            match prepare(&repo, &refs, c, path.into_owned(), entry, &mut buf)? {
                Ok(p) => prep.push(p),
                Err(s) => out.skipped.push(s),
            }
        }
        if prep.is_empty() {
            audit.append("apply", None, &[], 0)?;
            return Ok(out);
        }
        let (items, versions): (Vec<_>, Vec<_>) =
            prep.into_iter().map(|p| (p.item, p.identities)).unzip();
        let originals = Dir::at(root)?;
        let batch = TrashBatch {
            id: store::new_id(),
            created_at: timestamp(SystemTime::now()),
            reason: input.reason,
            bytes: items.iter().map(|i| i.size).sum(),
            items,
            restored: vec![],
        };
        out.batch = Some(journal::execute(
            trash,
            batch,
            audit,
            |tx, files, batch| {
                for (item, identities) in batch.items.iter().zip(versions) {
                    for (p, version) in std::iter::once(&item.path)
                        .chain(&item.sidecars)
                        .zip(identities)
                    {
                        let src = originals.end(p, false)?;
                        let dst = files.end(p, true)?;
                        tx.move_one(src, dst, version)?;
                    }
                }
                Ok(())
            },
        )?);
        Ok(out)
    })
}
