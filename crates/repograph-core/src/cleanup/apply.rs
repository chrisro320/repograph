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
    sidecar_sizes: Vec<u64>,
}
fn prepare(
    repo: &Repo,
    refs: &RefIndex,
    c: &CatalogFile,
    path: String,
    confirmed: Option<&ConfirmedItem>,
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
    if confirmed.is_some() && !meta.is_some_and(|m| m.cleanup == Some(Cleanup::ToClean)) {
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
    let sha256 = hex::encode(digest);
    if let Some(confirmed) = confirmed {
        if reasons
            .iter()
            .any(|r| !confirmed.acknowledge_reasons.contains(r))
            || super::protection::hard_refs(repo, refs, &path) > confirmed.acknowledge_hard_refs
        {
            return skip(SkipReason::Protected);
        }
        if sha256 != confirmed.sha256 {
            return skip(SkipReason::Changed);
        }
    }
    let sides = match super::sidecars::on_disk(repo, &path) {
        Err(e) if disk::missing(&e) => return skip(SkipReason::Changed),
        r => r?,
    };
    if sides.iter().any(|(p, _, _)| repo.file(p).is_none())
        || super::sidecars::indexed(repo, &path)
            .any(|side| !sides.iter().any(|(p, _, _)| p == side.path.as_ref()))
    {
        return skip(SkipReason::Changed);
    }
    let mut ids = vec![id];
    let mut names = vec![];
    let mut sidecar_sizes = vec![];
    for (p, id, len) in sides {
        size += len;
        names.push(p);
        ids.push(id);
        sidecar_sizes.push(len);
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
        sidecar_sizes,
    }))
}

fn deduplicate_sidecars(prepared: &mut [Prepared]) {
    let primaries: HashSet<_> = prepared.iter()
        .map(|p| crate::paths::collision_key(&p.item.path).into_owned())
        .collect();
    let mut claimed = HashSet::new();
    for p in prepared {
        let names = std::mem::take(&mut p.item.sidecars);
        let identities = std::mem::take(&mut p.identities);
        let sizes = std::mem::take(&mut p.sidecar_sizes);
        p.identities.push(identities[0]);
        for ((name, identity), size) in names.into_iter().zip(identities.into_iter().skip(1)).zip(sizes) {
            let key = crate::paths::collision_key(&name).into_owned();
            if primaries.contains(&key) || !claimed.insert(key) {
                p.item.size -= size;
            } else {
                p.item.sidecars.push(name);
                p.identities.push(identity);
            }
        }
    }
}
enum Mode<'a> {
    Confirmed(&'a [ConfirmedItem]),
    Discard(&'a [String]),
}

pub fn apply(
    root: &Path,
    settings: Settings,
    catalog: &CatalogStore,
    input: CleanupApplyInput,
) -> Result<CleanupApplyResult> {
    execute(root, settings, catalog, Mode::Confirmed(&input.items), input.reason)
}

pub fn discard(
    root: &Path,
    settings: Settings,
    catalog: &CatalogStore,
    input: DiscardInput,
) -> Result<CleanupApplyResult> {
    execute(
        root,
        settings,
        catalog,
        Mode::Discard(&input.paths),
        input.reason.unwrap_or_default().trim().to_owned(),
    )
}

fn execute(
    root: &Path,
    settings: Settings,
    catalog: &CatalogStore,
    mode: Mode<'_>,
    reason: String,
) -> Result<CleanupApplyResult> {
    store::write(root, catalog, |trash, c, audit, parent| {
        let repo = Repo::scan(
            root.into(),
            settings.with_catalog(root, Some(&catalog.path))?,
        )?;
        let refs = RefIndex::scan_cached(&repo)?;
        let mut out = CleanupApplyResult::default();
        let mut prep = Vec::new();
        let mut seen = HashSet::new();
        let mut buf = vec![0; 64 * 1024];
        let (entries, discarding): (Vec<_>, _) = match &mode {
            Mode::Confirmed(items) => (items.iter().map(|item| (item.path.as_str(), Some(item))).collect(), false),
            Mode::Discard(paths) => (paths.iter().map(|path| (path.as_str(), None)).collect(), true),
        };
        for (entry, confirmed) in entries {
            let path = normalize(entry)?;
            if !seen.insert(path.clone()) {
                continue;
            }
            match prepare(&repo, &refs, c, path.into_owned(), confirmed, &mut buf)? {
                Ok(p) => prep.push(p),
                Err(s) => out.skipped.push(s),
            }
        }
        if prep.is_empty() {
            audit.append("apply", None, &[], 0)?;
            return Ok(out);
        }
        if discarding {
            deduplicate_sidecars(&mut prep);
        }
        let checkpoint = if discarding { catalog.discard_checkpoint(parent)? } else { None };
        let (items, versions): (Vec<_>, Vec<_>) =
            prep.into_iter().map(|p| (p.item, p.identities)).unzip();
        let originals = Dir::at(root)?;
        let batch = TrashBatch {
            id: store::new_id(),
            created_at: timestamp(SystemTime::now()),
            reason,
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
        if let Some(batch) = &out.batch {
            catalog.record_discard(checkpoint, batch.id.clone());
        }
        Ok(out)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn cleanup_prepare_skips_a_sidecar_that_vanished_after_scan() {
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join("repograph.toml"), "[cleanup]\nsidecars=['{path}.import']\n").unwrap();
        fs::write(root.path().join("image.png"), b"image").unwrap();
        fs::write(root.path().join("image.png.import"), b"sidecar").unwrap();
        let settings = Settings::load(root.path(), None).unwrap();
        let repo = Repo::scan(root.path().into(), settings).unwrap();
        let refs = RefIndex::scan(&repo).unwrap();
        assert!(repo.file("image.png.import").is_some());
        fs::remove_file(root.path().join("image.png.import")).unwrap();
        let skipped = prepare(
            &repo,
            &refs,
            &CatalogFile::default(),
            "image.png".into(),
            None,
            &mut [0; 4096],
        ).unwrap().err().unwrap();
        assert_eq!(skipped.reason, SkipReason::Changed);
        assert!(root.path().join("image.png").exists());
    }
}
