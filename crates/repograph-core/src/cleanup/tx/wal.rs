use super::{files::*, TxKind};
use crate::platform_fs::{AtFlags, Errno, unlinkat};
use crate::{cleanup::disk::Dir, error::invalid, paths};
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeSet, fs, io::BufReader};

#[derive(Serialize, Deserialize, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "snake_case")]
pub(super) enum State { Pending, Applied, Restored, Aborted }

#[derive(Serialize, Deserialize)]
pub(super) struct Record {
    pub target_path: String,
    pub from_sha: Option<String>,
    pub to_sha: Option<String>,
    pub mode: u32,
    pub op: TxKind,
    pub sidecar_of: Option<String>,
    pub derived_from: Option<String>,
}

#[derive(Serialize, Deserialize)]
pub(super) struct Journal {
    pub state: State,
    pub undoing: bool,
    pub operations: Vec<Record>,
    pub created_dirs: BTreeSet<String>,
    #[serde(default)] pub label: Option<String>,
    #[serde(default)] pub created: Option<u64>,
}

pub(super) fn valid_id(id: &str) -> bool {
    uuid::Uuid::parse_str(id).is_ok_and(|u| u.hyphenated().to_string() == id)
}

fn sha_ok(hash: &str) -> bool {
    hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

impl Journal {
    pub fn save(&self, batch: &Dir) -> Result<()> {
        batch.atomic("journal.json", &serde_json::to_vec(self)?)?;
        batch.sync()?;
        Ok(())
    }

    pub fn load(batch: &Dir) -> Result<Self> {
        let file = batch.end("journal.json", false)?.open()?;
        let journal: Self = serde_json::from_reader(BufReader::new(file)).context(crate::tr!("cleanup.journal_read"))?;
        let mut seen = BTreeSet::new();
        let mut parents = BTreeSet::new();
        for item in &journal.operations {
            safe_path(&item.target_path)?;
            if !seen.insert(paths::collision_key(&item.target_path)) || item.from_sha.iter().chain(&item.to_sha).any(|s| !sha_ok(s)) {
                return Err(invalid(crate::tr!("cleanup.journal_invalid")));
            }
            if item.from_sha.is_none() { parents.extend(paths::parents(&item.target_path)); }
        }
        if journal.created_dirs.iter().any(|p| p.is_empty() || !parents.contains(p.as_str())) {
            return Err(invalid(crate::tr!("cleanup.journal_directory")));
        }
        Ok(journal)
    }

    pub fn verify(&self, root: &Dir, before: bool, buf: &mut [u8]) -> Result<()> {
        for r in &self.operations {
            let expected = if before { &r.from_sha } else { &r.to_sha };
            if current(root, &r.target_path, buf)?.as_ref() != expected.as_ref() { return Err(changed(&r.target_path)); }
        }
        Ok(())
    }

    pub fn check_scratch(&self, root: &Dir, id: &str) -> Result<()> {
        for (n, r) in self.operations.iter().enumerate() {
            if let Some(entry) = optional(root.end(&r.target_path, false))?
                && entry.dir.end(&temp_name(id, n), false)?.exists()? {
                return Err(invalid(crate::tr!("cleanup.scratch_exists", path = r.target_path)));
            }
        }
        Ok(())
    }

    pub fn verify_backups(&self, batch: &Dir, buf: &mut [u8]) -> Result<()> {
        let backup = batch.child("backup", false)?;
        for (n, r) in self.operations.iter().enumerate() {
            if r.from_sha.is_some() && r.from_sha != r.to_sha && current(&backup, &n.to_string(), buf)? != r.from_sha {
                return Err(invalid(crate::tr!("cleanup.backup_missing", path = r.target_path)));
            }
        }
        Ok(())
    }

    pub fn reverse(&mut self, root: &Dir, batch: &Dir, id: &str, buf: &mut [u8]) -> Result<()> {
        let backup = batch.child("backup", false)?;
        for (n, r) in self.operations.iter().enumerate().rev() {
            let path = &r.target_path;
            let temp = temp_name(id, n);
            if let Some(e) = optional(root.end(path, false))? {
                optional(e.dir.unlink(&temp))?;
            }
            let actual = current(root, path, buf)?;
            if actual == r.from_sha { continue; }
            if actual != r.to_sha {
                if self.undoing { return Err(changed(path)); }
                continue;
            }
            if r.from_sha.is_some() {
                let src = backup.end(&n.to_string(), false)?.open()?;
                install(root, r, &temp, &src, true, buf)?;
            } else {
                remove(root, path, &temp)?;
            }
            #[cfg(test)] super::tests::checkpoint("restoring");
        }
        for p in self.created_dirs.iter().rev() {
            let Some(e) = optional(root.end(p, false))? else { continue };
            match unlinkat(&e.dir.0, &e.name, AtFlags::REMOVEDIR) {
                Ok(()) => e.dir.sync()?,
                Err(Errno::NOENT | Errno::NOTEMPTY) => (),
                Err(e) => return Err(std::io::Error::from(e).into()),
            }
        }
        self.state = if self.undoing { State::Restored } else { State::Aborted };
        self.save(batch)
    }
}

pub(super) fn temp_name(id: &str, n: usize) -> String { format!(".repograph-tx-{id}-{n}") }

pub(super) const ACTIVE: &str = ".active";

pub(super) fn begin(tx: &Dir) -> Result<()> {
    tx.atomic(ACTIVE, b"")?;
    tx.sync()?;
    Ok(())
}

pub(super) fn finish(tx: &Dir) -> Result<()> {
    if optional(tx.unlink(ACTIVE))?.is_some() { tx.sync()?; }
    Ok(())
}

pub(super) fn batches(tx: &Dir) -> Result<Vec<(String, Journal)>> {
    let mut found = Vec::new();
    for entry in fs::read_dir(tx.proc_path()?)? {
        let name = entry?.file_name();
        let Some(name) = name.to_str().filter(|n| valid_id(n)) else { continue };
        found.push((name.to_owned(), Journal::load(&tx.child(name, false)?)?));
    }
    Ok(found)
}

pub(super) fn recover_all(root: &Dir, tx: &Dir, read_only: bool) -> Result<()> {
    let mut buf = Vec::new();
    for entry in fs::read_dir(tx.proc_path()?)? {
        let entry = entry?;
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        if name.strip_prefix(".preparing-").is_some_and(valid_id) {
            if !read_only { tx.remove_batch(name)?; }
            continue;
        }
        if !valid_id(name) { continue; }
        let batch = tx.child(name, false)?;
        let mut j = Journal::load(&batch)?;
        if j.state == State::Pending {
            if read_only { return Err(invalid(crate::tr!("cleanup.recovery_read_only"))); }
            buf.resize(64 * 1024, 0);
            j.reverse(root, &batch, name, &mut buf)?;
        }
    }
    if !read_only { finish(tx)?; }
    Ok(())
}
