use super::{TxKind, TxOperation, files::*, wal::{Journal, Record, State}};
use crate::{cleanup::{disk::Dir, sidecars}, config::Settings, error::invalid, paths};
use anyhow::{Context, Result};
use crate::platform_fs::permissions_mode;
use std::collections::{BTreeSet, HashMap, HashSet};

pub(super) struct Plan<'a> {
    pub journal: Journal,
    pub staged: Vec<Option<&'a str>>,
}

pub(super) fn plan<'a>(root: &Dir, stage: &Dir, operations: &'a [TxOperation], settings: &Settings, buf: &mut [u8]) -> Result<Plan<'a>> {
    if operations.is_empty() { return Err(invalid(crate::tr!("cleanup.no_operations"))); }
    let mut records = Vec::new();
    let mut staged = Vec::new();
    let primary: HashMap<_, _> = operations.iter().map(|op| (paths::collision_key(&op.target_path), op.op)).collect();
    let mut seen = HashMap::new();
    let mut created_dirs = BTreeSet::new();
    let mut add = |path: &str, op: &'a TxOperation, side: bool| -> Result<()> {
        let file = target_file(root, path, settings)?;
        if side && file.is_none() { return Ok(()); }
        if let Some(previous) = seen.insert(paths::collision_key(path).into_owned(), op.op == TxKind::DeleteToTrash) {
            if side && previous == (op.op == TxKind::DeleteToTrash) { return Ok(()); }
            return Err(invalid(crate::tr!("cleanup.operation_conflict", path = path)));
        }
        let from_sha = file.as_ref().map(|f| digest(f, buf)).transpose()?;
        if !side && from_sha != op.expected_from_sha { return Err(changed(path)); }
        let mode = file.as_ref().map(|f| f.metadata()).transpose()?.map_or(0o600, |m| permissions_mode(&m) & 0o777);
        let to_sha = if op.op == TxKind::DeleteToTrash {
            None
        } else if side {
            from_sha.clone()
        } else {
            let name = op.staged_file.as_deref().ok_or_else(|| invalid(crate::tr!("cleanup.stage_missing")))?;
            Some(digest(&staged_file(stage, name)?, buf)?)
        };
        if from_sha.is_none() {
            for p in paths::parents(path).take_while(|p| !p.is_empty()) {
                if created_dirs.contains(p) { break; }
                if optional(root.end(p, false).and_then(|e| e.dir.child(&e.name, false)))?.is_some() { break; }
                created_dirs.insert(p.to_owned());
            }
        }
        records.push(Record { target_path: path.into(), from_sha, to_sha, mode, op: op.op, sidecar_of: side.then(|| op.target_path.clone()), derived_from: op.derived_from.clone() });
        staged.push(if side { None } else { op.staged_file.as_deref() });
        Ok(())
    };
    for op in operations {
        if (op.op == TxKind::Create) != op.expected_from_sha.is_none() || (op.op == TxKind::DeleteToTrash) != op.staged_file.is_none() {
            return Err(invalid(crate::tr!("cleanup.operation_incomplete")));
        }
        if let Some(path) = &op.derived_from {
            target_file(root, path, settings)?;
        }
        add(&op.target_path, op, false)?;
        let mut declared: HashSet<&str> = op.sidecars.iter().map(String::as_str).collect();
        for side in sidecars::names(&settings.config.cleanup.sidecars, &op.target_path) {
            declared.remove(side.as_str());
            if let Some(kind) = primary.get(&paths::collision_key(&side)) {
                if (*kind == TxKind::DeleteToTrash) != (op.op == TxKind::DeleteToTrash) {
                    return Err(invalid(crate::tr!("cleanup.sidecar_conflict", side = side)));
                }
                continue;
            }
            add(&side, op, true)?;
        }
        if !declared.is_empty() { return Err(invalid(crate::tr!("cleanup.unpaired_sidecar"))); }
    }
    if seen.keys().any(|path| paths::parents(path).any(|p| seen.contains_key(p))) { return Err(invalid(crate::tr!("cleanup.nested_operations"))); }
    Ok(Plan { journal: Journal { state: State::Pending, undoing: false, operations: records, created_dirs, label: None, created: None }, staged })
}

pub(super) fn backup(root: &Dir, batch: &Dir, journal: &Journal, buf: &mut [u8]) -> Result<()> {
    let backup = batch.create_new("backup")?;
    for (n, r) in journal.operations.iter().enumerate() {
        let Some(expected) = &r.from_sha else { continue };
        let file = open(root, &r.target_path)?.ok_or_else(|| changed(&r.target_path))?;
        backup.atomic_with(&n.to_string(), ".copying", false, |out| {
            if image(&file, out, buf)? != *expected { return Err(changed(&r.target_path)); }
            Ok(())
        }).context(crate::tr!("cleanup.backup_failed"))?;
        #[cfg(test)] super::tests::checkpoint("backup");
    }
    backup.sync()?;
    Ok(())
}
