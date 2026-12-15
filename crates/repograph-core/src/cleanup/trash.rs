use super::{
    disk::{self, Dir},
    plan::fingerprint,
    store,
    transaction::Moves,
};
use crate::{
    api::*, catalog::CatalogStore, config::Settings, error::invalid, identity::Identity,
    paths::normalize,
};
use anyhow::{Context, Result};
use std::{collections::{BTreeSet, HashSet}, fs, path::Path};
pub fn list(root: &Path) -> Result<TrashList> {
    let dir = match store::trash_dir(root, false) {
        Err(e) if disk::missing(&e) => return Ok(TrashList::default()),
        r => r?,
    };
    let _lock = crate::platform_fs::lock_dir(&dir.0, true)?;
    let mut out = TrashList::default();
    for child in fs::read_dir(dir.proc_path()?)? {
        let child = match child {
            Ok(c) => c,
            Err(e) => {
                eprintln!("repograph: skipping unreadable trash entry: {e}");
                continue;
            }
        };
        let name = child.file_name();
        let Some(id) = name.to_str().filter(|n| store::id_ok(n)) else {
            continue;
        };
        match store::read_batch(&dir, id) {
            Ok(b) if fully_restored(&b) => (),
            Ok(b) => {
                if let Some(bytes) = out.bytes.checked_add(b.bytes) {
                    out.bytes = bytes;
                    out.batches.push(b);
                } else {
                    eprintln!("repograph: skipping trash batch {id}: byte count overflow");
                }
            }
            Err(e) => eprintln!("repograph: skipping unreadable trash batch {id}: {e:#}"),
        }
    }
    out.batches.sort_unstable_by(|a, b| {
        b.created_at
            .cmp(&a.created_at)
            .then_with(|| b.id.cmp(&a.id))
    });
    Ok(out)
}
fn fully_restored(batch: &TrashBatch) -> bool {
    !batch.items.is_empty() && batch.items.iter().all(|item| batch.restored.contains(&item.path))
}
fn drop_restored(trash: &Dir, batch: &TrashBatch) {
    if !fully_restored(batch) {
        return;
    }
    let staging = format!(".purging-{}", batch.id);
    let dropped = trash.end(&batch.id, false)
        .and_then(|from| from.rename_to(&trash.end(&staging, false)?))
        .and_then(|()| trash.remove_batch(&staging));
    if let Err(e) = dropped {
        eprintln!("repograph: could not remove restored trash batch {}: {e:#}", batch.id);
    }
}
pub(crate) fn held_paths(root: &Path) -> Result<HashSet<String>> {
    let mut paths = HashSet::new();
    for batch in list(root)?.batches {
        let restored: HashSet<_> = batch.restored.into_iter().collect();
        paths.extend(batch.items.into_iter().map(|item| item.path).filter(|path| !restored.contains(path)));
    }
    Ok(paths)
}
fn restored_unchanged(
    originals: &Dir,
    root: &Path,
    settings: &Settings,
    item: &TrashItem,
    buf: &mut [u8],
) -> Result<bool> {
    for name in std::iter::once(&item.path).chain(&item.sidecars) {
        disk::ordinary(root, settings, name)?;
        let file = match originals.end(name, false).and_then(|entry| entry.open()) {
            Err(error) if disk::missing(&error) => return Ok(false),
            result => result?,
        };
        if name == &item.path {
            let digest = match fingerprint(&file, buf) {
                Err(error) if matches!(
                    error.downcast_ref::<crate::error::DomainError>(),
                    Some(crate::error::DomainError::SourceChanged(_))
                ) => return Ok(false),
                result => result?.0,
            };
            if hex::encode(digest) != item.sha256 {
                return Ok(false);
            }
        }
    }
    Ok(true)
}

pub fn restore(
    root: &Path,
    settings: &Settings,
    catalog: &CatalogStore,
    input: RestoreInput,
) -> Result<RestoreResult> {
    restore_impl(root, settings, catalog, input, false)
}

pub fn restore_undo(
    root: &Path,
    settings: &Settings,
    catalog: &CatalogStore,
    input: RestoreInput,
) -> Result<RestoreResult> {
    restore_impl(root, settings, catalog, input, true)
}

fn restore_impl(
    root: &Path,
    settings: &Settings,
    catalog: &CatalogStore,
    input: RestoreInput,
    strict: bool,
) -> Result<RestoreResult> {
    store::check_id(&input.batch_id)?;
    store::write(root, catalog, |trash, _, audit, _| {
        let mut batch = store::read_batch(trash, &input.batch_id)?;
        let dir = trash.child(&batch.id, false)?;
        if super::recovery::pending(&dir)? {
            super::journal::seal(&dir, &batch)?;
        }
        let files = match dir.child("files", false) {
            Ok(files) => Some(files),
            Err(e) if disk::missing(&e) => None,
            Err(e) => return Err(e),
        };
        let originals = Dir::at(root)?;
        let mut out = RestoreResult::default();
        let mut requested = BTreeSet::new();
        if let Some(paths) = &input.paths {
            for path in paths {
                let p = normalize(path)?;
                disk::original(&p)?;
                requested.insert(p.into_owned());
            }
        }
        let all = input.paths.is_none();
        let mut total = 0;
        let original_count = batch.restored.len();
        let original_bytes = batch.bytes;
        let mut buf = vec![0; 64 * 1024];
        Moves::transaction(|tx| {
            for item in &batch.items {
                let p = &item.path;
                if !all && !requested.remove(p) {
                    continue;
                }
                if batch.restored.contains(p) {
                    if strict && !restored_unchanged(&originals, root, settings, item, &mut buf)? {
                        out.skipped.push(CleanupSkip {
                            path: p.clone(),
                            reason: SkipReason::Changed,
                        });
                    } else if !all {
                        out.skipped.push(CleanupSkip {
                            path: p.clone(),
                            reason: if crate::access::checked(root, &settings.config.scan, p)?
                                .try_exists()?
                            {
                                SkipReason::Occupied
                            } else {
                                SkipReason::MissingInTrash
                            },
                        })
                    }
                    continue;
                }
                let mut moves = Vec::new();
                let mut reason = None;
                for name in std::iter::once(p).chain(&item.sidecars) {
                    disk::ordinary(root, settings, name)?;
                    match originals.end(name, false) {
                        Ok(e) if e.exists()? => {
                            reason = Some(SkipReason::Occupied);
                            break;
                        }
                        Err(e) if !disk::missing(&e) => return Err(e),
                        _ => (),
                    }
                    let Some(files) = &files else {
                        reason = Some(SkipReason::MissingInTrash);
                        break;
                    };
                    let read = files.end(name, false).and_then(|e| {
                        let id = Identity::file(&e.open()?)?;
                        Ok((e, id))
                    });
                    match read {
                        Ok((source, id)) => moves.push((name, source, id)),
                        Err(e) if disk::missing(&e) => {
                            reason = Some(SkipReason::MissingInTrash);
                            break;
                        }
                        Err(e) => return Err(e),
                    }
                }
                if let Some(reason) = reason {
                    out.skipped.push(CleanupSkip {
                        path: p.clone(),
                        reason,
                    });
                    continue;
                }
                for (name, src, id) in moves {
                    tx.move_one(src, originals.end(name, true)?, id)?;
                }
                total += item.size;
                out.restored.push(p.clone());
                batch.restored.push(p.clone());
            }
            for p in requested {
                out.skipped.push(CleanupSkip {
                    path: p,
                    reason: SkipReason::MissingInTrash,
                })
            }
            if strict && let Some(skipped) = out.skipped.first() {
                return Err(crate::error::conflict(crate::tr!("cleanup.file_changed", path = &skipped.path)));
            }
            batch.bytes -= total;
            store::save(&dir, &batch)?;
            if let Err(e) = audit.append(
                "restore",
                Some(&batch.id),
                &out.restored.iter().map(String::as_str).collect::<Vec<_>>(),
                total,
            ) {
                batch.restored.truncate(original_count);
                batch.bytes = original_bytes;
                store::save(&dir, &batch)?;
                return Err(e);
            }
            Ok(())
        })?;
        drop(dir);
        drop_restored(trash, &batch);
        Ok(out)
    })
}
pub fn purge(root: &Path, catalog: &CatalogStore, input: PurgeInput) -> Result<String> {
    store::check_id(&input.batch_id)?;
    if input.batch_id != input.confirm {
        return Err(invalid(crate::tr!("cleanup.confirm_batch")));
    }
    store::write(root, catalog, |trash, _, audit, _| {
        let batch = store::read_batch(trash, &input.batch_id)?;
        let held: Vec<_> = batch
            .items
            .iter()
            .filter(|i| !batch.restored.contains(&i.path))
            .map(|i| i.path.as_str())
            .collect();
        let staging = format!(".purging-{}", batch.id);
        let from = trash.end(&batch.id, false)?;
        let to = trash.end(&staging, false)?;
        from.rename_to(&to)?;
        if let Err(e) = audit.append("purge", Some(&batch.id), &held, batch.bytes) {
            to.rename_to(&from)?;
            return Err(e);
        }
        if let Err(e) = trash.remove_batch(&staging) {
            to.rename_to(&from)
                .context("could not return partially purged batch to trash")?;
            return Err(e);
        }
        Ok(batch.id)
    })
}
