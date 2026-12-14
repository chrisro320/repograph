use super::disk::Dir;
use crate::{config::Settings, error::invalid};
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::{fs::File, path::Path};
use files::*;
use wal::{Journal, State};

mod files;
mod prepare;
mod wal;
#[cfg(test)] mod tests;

fn label_in(label: &str, locale: crate::i18n::Locale) -> String {
    let key = "server.drift.rewrite_label";
    if matches!(label, "repair.broken" | "repair.format") {
        crate::i18n::text_in(locale, label, &[])
    } else if label == key || label == crate::i18n::text_in(crate::i18n::Locale::ZhTw, key, &[]) {
        crate::i18n::text_in(locale, key, &[])
    } else {
        label.to_owned()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TxKind { Replace, Create, DeleteToTrash }

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TxOperation {
    pub op: TxKind,
    pub target_path: String,
    pub expected_from_sha: Option<String>,
    pub staged_file: Option<String>,
    #[serde(default)] pub sidecars: Vec<String>,
    pub derived_from: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct TxBatch { pub id: String, pub label: String, pub created: u64, pub files: usize }

pub(super) fn lock(root: &Dir) -> Result<(File, Dir)> {
    let guard = files::lock(root)?;
    if let Some(tx) = optional(guard.1.child("tx", false))? && tx.end(wal::ACTIVE, false)?.exists()? {
        wal::recover_all(root, &tx, false)?;
    }
    Ok(guard)
}

pub struct TxEngine<'a> {
    root: &'a Path,
    read_only: bool,
}

impl<'a> TxEngine<'a> {
    pub fn new(root: &'a Path, read_only: bool) -> Self { Self { root, read_only } }

    fn writable(&self) -> Result<()> {
        if self.read_only { return Err(invalid(crate::tr!("cleanup.read_only"))); }
        Ok(())
    }

    pub fn fingerprint(&self, path: &str, settings: &Settings) -> Result<String> {
        let root = directory(self.root)?;
        let file = target_file(&root, path, settings)?
            .ok_or_else(|| crate::error::missing(crate::tr!("cleanup.file_missing", path = path)))?;
        digest(&file, &mut vec![0; 64 * 1024])
    }

    pub fn preview(&self, stage_dir: &Path, operations: &[TxOperation], settings: &Settings) -> Result<()> {
        let root = directory(self.root)?;
        let stage = stage_directory(&root, stage_dir)?;
        prepare::plan(&root, &stage, operations, settings, &mut vec![0; 64 * 1024])?;
        Ok(())
    }

    pub fn recover(&self) -> Result<()> {
        let root = directory(self.root)?;
        let Some(tx) = optional(root.child(".repograph", false).and_then(|meta| meta.child("tx", false)))? else { return Ok(()) };
        if self.read_only { return wal::recover_all(&root, &tx, true); }
        let (_lock, _) = files::lock(&root)?;
        wal::recover_all(&root, &tx, false)
    }

    pub fn commit(&self, stage_dir: &Path, operations: &[TxOperation], settings: &Settings, label: &str) -> Result<String> {
        self.commit_checked(stage_dir, operations, settings, label, |_| Ok(()))
    }

    pub(crate) fn commit_move(&self, stage_dir: &Path, operations: &[TxOperation], settings: &Settings, label: &str) -> Result<String> {
        self.commit_checked(stage_dir, operations, settings, label, |journal| {
            let moved = journal.operations.iter_mut().filter(|r| r.op != TxKind::Replace);
            let (mut created, removed): (Vec<_>, Vec<_>) = moved.partition(|r| r.op == TxKind::Create);
            if created.is_empty() || created.len() != removed.len() {
                return Err(invalid(crate::tr!("cleanup.operation_incomplete")));
            }
            if created.iter().chain(&removed).any(|r| r.sidecar_of.is_some()) {
                return Err(invalid(crate::tr!("repair.sidecars")));
            }
            for (dest, src) in created.iter_mut().zip(&removed) {
                if src.op != TxKind::DeleteToTrash || dest.derived_from.as_ref() != Some(&src.target_path) || dest.to_sha != src.from_sha {
                    return Err(changed(&src.target_path));
                }
                dest.mode = src.mode;
            }
            Ok(())
        })
    }

    fn commit_checked(&self, stage_dir: &Path, operations: &[TxOperation], settings: &Settings, label: &str, check: impl FnOnce(&mut Journal) -> Result<()>) -> Result<String> {
        self.writable()?;
        let root = directory(self.root)?;
        let (_lock, meta) = lock(&root)?;
        #[cfg(test)] tests::checkpoint("locked");
        let stage = stage_directory(&root, stage_dir)?;
        let mut buf = vec![0; 64 * 1024];
        let prepare::Plan { mut journal, staged } = prepare::plan(&root, &stage, operations, settings, &mut buf)?;
        check(&mut journal)?;
        journal.label = Some(label.to_owned());
        journal.created = Some(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)?.as_secs());
        let tx = meta.child("tx", true)?;
        super::store::gitignore(&tx)?;
        wal::begin(&tx)?;
        let id = uuid::Uuid::new_v4().to_string();
        journal.check_scratch(&root, &id)?;
        let preparing = format!(".preparing-{id}");
        let batch = tx.create_new(&preparing)?;
        #[cfg(windows)]
        let batch_id = crate::identity::Identity::file(&batch.0)?.inode;
        let mut publish = || -> Result<()> {
            prepare::backup(&root, &batch, &journal, &mut buf)?;
            journal.verify(&root, true, &mut buf)?;
            journal.save(&batch)?;
            #[cfg(test)] tests::checkpoint("prepared");
            tx.end(&preparing, false)?.rename_to(&tx.end(&id, false)?)?;
            Ok(())
        };
        if let Err(e) = publish() {
            tx.remove_batch(&preparing)?;
            wal::finish(&tx)?;
            return Err(e);
        }
        tx.sync()?;
        #[cfg(windows)]
        let batch = {
            let moved = tx.child(&id, false)?;
            anyhow::ensure!(crate::identity::Identity::file(&moved.0)?.inode == batch_id, "transaction directory changed after publication");
            moved
        };
        #[cfg(test)] tests::checkpoint("pending");
        let apply = || -> Result<()> {
            for (n, (r, staged_path)) in journal.operations.iter().zip(staged).enumerate() {
                let path = &r.target_path;
                if staged_path.is_none() || r.from_sha == r.to_sha {
                    if current(&root, path, &mut buf)? != r.from_sha { return Err(changed(path)); }
                    if r.from_sha == r.to_sha { continue; }
                }
                let temp = wal::temp_name(&id, n);
                if let Some(name) = staged_path {
                    let src = staged_file(&stage, name)?;
                    install(&root, r, &temp, &src, false, &mut buf)?;
                } else {
                    remove(&root, path, &temp)?;
                }
                #[cfg(test)] tests::checkpoint("applying");
            }
            Ok(())
        };
        if let Err(e) = apply() {
            journal.reverse(&root, &batch, &id, &mut buf).with_context(|| crate::tr!("cleanup.interrupted", error = e))?;
            wal::finish(&tx)?;
            return Err(e);
        }
        journal.state = State::Applied;
        journal.save(&batch).context(crate::tr!("cleanup.journal_save"))?;
        #[cfg(test)] tests::checkpoint("applied");
        wal::finish(&tx)?;
        Ok(id)
    }

    pub fn last_change(&self, path: &str) -> Result<Option<TxBatch>> {
        let root = directory(self.root)?;
        let Some(tx) = optional(root.child(".repograph", false).and_then(|meta| meta.child("tx", false)))? else { return Ok(None) };
        let latest = wal::batches(&tx)?.into_iter()
            .filter(|(_, j)| j.state == State::Applied && !j.undoing)
            .filter_map(|(id, j)| {
                let changed = j.operations.iter().filter(|r| r.from_sha != r.to_sha);
                let to_sha = changed.clone().find(|r| r.target_path == path)?.to_sha.clone();
                let label = label_in(&j.label?, crate::i18n::current());
                Some((TxBatch { id, label, created: j.created?, files: changed.count() }, to_sha))
            })
            .max_by_key(|(batch, _)| batch.created);
        let Some((batch, to_sha)) = latest else { return Ok(None) };
        Ok((current(&root, path, &mut vec![0; 64 * 1024])? == to_sha).then_some(batch))
    }

    pub fn undo(&self, batch_id: &str) -> Result<()> {
        self.writable()?;
        if !wal::valid_id(batch_id) { return Err(invalid(crate::tr!("cleanup.transaction_id"))); }
        let root = directory(self.root)?;
        let (_lock, meta) = lock(&root)?;
        let tx = meta.child("tx", false)?;
        let batch = tx.child(batch_id, false).context(crate::tr!("cleanup.transaction_missing"))?;
        let mut j = Journal::load(&batch)?;
        if j.state != State::Applied { return Err(invalid(crate::tr!("cleanup.transaction_undo_state"))); }
        let mut buf = vec![0; 64 * 1024];
        j.verify(&root, false, &mut buf)?;
        j.check_scratch(&root, batch_id)?;
        j.verify_backups(&batch, &mut buf)?;
        wal::begin(&tx)?;
        j.undoing = true;
        j.state = State::Pending;
        j.save(&batch)?;
        #[cfg(test)] tests::checkpoint("undoing");
        j.reverse(&root, &batch, batch_id, &mut buf)?;
        wal::finish(&tx)
    }
}

#[cfg(test)]
mod locale_tests {
    use super::*;

    #[test]
    fn transaction_labels_render_codes_and_legacy_text() {
        let key = "server.drift.rewrite_label";
        let old = crate::i18n::text_in(crate::i18n::Locale::ZhTw, key, &[]);
        let en = crate::i18n::text_in(crate::i18n::Locale::En, key, &[]);
        assert_eq!(label_in(key, crate::i18n::Locale::En), en);
        assert_eq!(label_in(&old, crate::i18n::Locale::En), en);
        assert_eq!(label_in(&old, crate::i18n::Locale::ZhTw), old);
        assert_eq!(label_in("Custom label", crate::i18n::Locale::En), "Custom label");
    }
}
