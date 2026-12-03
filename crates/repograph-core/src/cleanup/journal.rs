use super::{
    disk::Dir,
    recovery,
    store::{self, Audit},
    transaction::Moves,
};
use crate::api::TrashBatch;
use anyhow::{Context, Result};

pub(super) fn seal(dir: &Dir, batch: &TrashBatch) -> Result<()> {
    store::save(dir, batch)?;
    dir.unlink(recovery::MARKER)?;
    dir.0.sync_all()?;
    Ok(())
}
fn log(audit: &mut Audit, batch: &TrashBatch) -> Result<()> {
    let paths: Vec<_> = batch.items.iter().map(|i| i.path.as_str()).collect();
    audit.append("apply", Some(&batch.id), &paths, batch.bytes)
}

pub(super) fn execute(
    trash: &Dir,
    batch: TrashBatch,
    audit: &mut Audit,
    move_files: impl FnOnce(&mut Moves, &Dir, &TrashBatch) -> Result<()>,
) -> Result<TrashBatch> {
    let dir = trash.create_new(&batch.id)?;
    let id = &batch.id;
    let start = || -> Result<_> {
        let files = dir.child("files", true)?;
        dir.atomic(recovery::MARKER, b"")?;
        store::save(&dir, &batch)?;
        trash.0.sync_all()?;
        Ok(files)
    };
    let files = match start() {
        Ok(files) => files,
        Err(e) => {
            trash.remove_batch(id)?;
            return Err(e);
        }
    };
    let moved = Moves::transaction(|tx| {
        move_files(tx, &files, &batch)?;
        // The manifest is already durable. An interrupted apply remains recoverable until the marker is removed.
        log(audit, &batch)
    });
    if let Err(error) = moved {
        let batch = recovery::remaining(&dir, batch)
            .with_context(|| format!("apply failed ({error:#}); unfinished journal retained"))?;
        if batch.items.is_empty() && store::empty_tree(&files.proc_path())? {
            trash.remove_batch(&batch.id)?;
        } else {
            seal(&dir, &batch)?;
            if !batch.items.is_empty() {
                log(audit, &batch)?;
            }
        }
        anyhow::bail!("cleanup batch {} failed: {error:#}", batch.id);
    }
    dir.unlink(recovery::MARKER)?;
    dir.0.sync_all()?;
    Ok(batch)
}
