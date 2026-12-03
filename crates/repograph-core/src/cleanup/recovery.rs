//! An unfinished manifest describes intended moves. Derive its recoverable contents from the pinned trash directory, never from the current worktree.
use super::{
    disk::{self, Dir},
    plan::fingerprint,
};
use crate::api::{TrashBatch, TrashItem};
use anyhow::Result;
use std::fs::File;

pub(super) const MARKER: &str = ".applying";
pub(super) fn pending(dir: &Dir) -> Result<bool> {
    dir.end(MARKER, false)?.exists()
}
fn held(files: &Dir, p: &str) -> Result<Option<File>> {
    match files.end(p, false).and_then(|e| e.open()) {
        Ok(f) => Ok(Some(f)),
        Err(e) if disk::missing(&e) => Ok(None),
        Err(e) => Err(e),
    }
}
pub(super) fn remaining(dir: &Dir, mut batch: TrashBatch) -> Result<TrashBatch> {
    let files = dir.child("files", false)?;
    batch.bytes = 0;
    batch.restored.clear();
    let mut buf = Vec::new();
    for mut item in std::mem::take(&mut batch.items) {
        let primary = held(&files, &item.path)?;
        item.size = primary
            .as_ref()
            .map(File::metadata)
            .transpose()?
            .map_or(0, |m| m.len());
        for p in std::mem::take(&mut item.sidecars) {
            let Some(side) = held(&files, &p)? else {
                continue;
            };
            if primary.is_some() {
                item.size += side.metadata()?.len();
                item.sidecars.push(p);
            } else {
                // Its primary was returned but this sidecar's path was reoccupied during rollback.
                // Give it its own restore target and its own content fingerprint.
                buf.resize(64 * 1024, 0);
                let (sha, _, size) = fingerprint(&side, &mut buf)?;
                batch.items.push(TrashItem {
                    path: p,
                    size,
                    sha256: hex::encode(sha),
                    sidecars: vec![],
                    git: None,
                });
                batch.bytes += size;
            }
        }
        if primary.is_some() {
            batch.bytes += item.size;
            batch.items.push(item);
        }
    }
    Ok(batch)
}
