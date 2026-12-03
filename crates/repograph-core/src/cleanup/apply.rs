use super::{
    disk::{self, Dir},
    plan::{fingerprint, sidecars},
    store,
    transaction::Moves,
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
    hash: &str,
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
    if !super::reasons(
        refs.usage(&path).used,
        repo.zone(f.zone).map(|(_, z)| z.role),
        meta,
    )
    .is_empty()
    {
        return skip(SkipReason::Protected);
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
    let sha256 = hex::encode(digest);
    if sha256 != hash {
        return skip(SkipReason::Changed);
    }
    let sides = sidecars(repo, &path)?;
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
        },
        identities: ids,
    }))
}
/// The inventory and reference graph are rebuilt after taking the locks, never borrowed from the plan being confirmed.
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
        let refs = RefIndex::scan(&repo)?;
        let mut out = CleanupApplyResult::default();
        let mut prep = Vec::new();
        let mut seen = HashSet::new();
        let mut buf = vec![0; 64 * 1024];
        for entry in &input.items {
            let path = normalize(&entry.path)?;
            if !seen.insert(path.clone()) {
                continue;
            }
            match prepare(&repo, &refs, c, path.into_owned(), &entry.sha256, &mut buf)? {
                Ok(p) => prep.push(p),
                Err(s) => out.skipped.push(s),
            }
        }
        if prep.is_empty() {
            audit.append("apply", None, &[], 0)?;
            return Ok(out);
        }
        let id = store::new_id();
        let dir = trash.create_new(&id)?;
        let files = dir.child("files", true)?;
        let originals = Dir::at(root)?;
        let mut batch = TrashBatch {
            id,
            created_at: timestamp(SystemTime::now()),
            reason: input.reason,
            items: vec![],
            restored: vec![],
            bytes: 0,
        };
        let moved = Moves::transaction(|tx| {
            for Prepared { item, identities } in prep {
                for (p, version) in std::iter::once(&item.path)
                    .chain(&item.sidecars)
                    .zip(identities)
                {
                    let src = originals.end(p, false)?;
                    let dst = files.end(p, true)?;
                    tx.move_one(src, dst, version)?;
                }
                batch.bytes += item.size;
                batch.items.push(item);
            }
            store::save(&dir, &batch)?;
            audit.append(
                "apply",
                Some(&batch.id),
                &batch
                    .items
                    .iter()
                    .map(|i| i.path.as_str())
                    .collect::<Vec<_>>(),
                batch.bytes,
            )?;
            Ok(())
        });
        if let Err(e) = moved {
            if store::empty_tree(&files.proc_path()).unwrap_or(false) {
                trash.remove_batch(&batch.id)?;
            }
            return Err(anyhow::anyhow!("cleanup batch failed: {e:#}"));
        }
        out.batch = Some(batch);
        Ok(out)
    })
}
