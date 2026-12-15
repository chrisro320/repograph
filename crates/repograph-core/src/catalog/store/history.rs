use super::{CatalogStore, revision};
use crate::error::conflict;
use anyhow::{Context, Result, ensure};
use crate::platform_fs::{AtFlags, Errno, Mode, OFlags, catalog_lock, open_root, openat, sync_dir, unlinkat};
use std::{
    collections::VecDeque,
    ffi::OsString,
    fs::File,
    io::Read,
    path::Path,
    sync::{Arc, Mutex},
};

pub(super) enum CatalogUndo {
    Unchanged,
    Remove,
    Replace { start: usize, end: usize, original: Box<[u8]> },
}

impl CatalogUndo {
    pub(super) fn capture(before: Option<Vec<u8>>, after: Option<&[u8]>) -> Self {
        let Some(after) = after else { return Self::Unchanged };
        let Some(before) = before else { return Self::Remove };
        let start = before.iter().zip(after).take_while(|(a, b)| a == b).count();
        let suffix = before[start..].iter().rev().zip(after[start..].iter().rev())
            .take_while(|(a, b)| a == b).count();
        let original = if start + suffix == 0 {
            before.into_boxed_slice()
        } else {
            Box::from(&before[start..before.len() - suffix])
        };
        Self::Replace { start, end: after.len() - suffix, original }
    }
}

pub(super) enum MovedFiles {
    Unit(crate::units::MovedUnit),
    Asset(crate::rename::RenamedAsset),
}

impl MovedFiles {
    fn undo(&mut self, catalog: impl FnOnce() -> Result<()>) -> Result<Vec<crate::rename::RestoredFile>> {
        match self {
            Self::Unit(unit) => unit.undo(catalog).map(|()| Vec::new()),
            Self::Asset(asset) => asset.undo(catalog),
        }
    }
}

struct Step {
    tag: Option<String>,
    catalog: CatalogUndo,
    config: Option<Arc<str>>,
    after_config: Option<Arc<str>>,
    after_revision: String,
    unit: Option<Box<MovedFiles>>,
    trash_batch: Option<String>,
}

pub(crate) struct DiscardCheckpoint {
    config: Option<Arc<str>>,
    revision: String,
}

pub struct DiscardUndo {
    pub batch_id: String,
    checkpoint: DiscardCheckpoint,
}

pub struct CatalogUndoResult<T> {
    pub revision: String,
    pub prepared: Option<T>,
    pub moved_unit: bool,
    pub discard: Option<DiscardUndo>,
}

struct Target {
    dir: File,
    name: OsString,
}

pub struct UndoHistory {
    target: Mutex<Target>,
    steps: Mutex<VecDeque<Step>>,
}

fn locate(root: &Path, config: Option<&Path>) -> Result<Target> {
    #[cfg(not(target_os = "linux"))]
    let canonical = root.canonicalize()?;
    #[cfg(not(target_os = "linux"))]
    let root = canonical.as_path();
    let logical = config.map_or_else(|| root.join("repograph.toml"), Path::to_path_buf);
    let path = match logical.canonicalize() {
        Ok(path) => {
            let parent = logical.parent().context("config directory")?;
            #[cfg(not(target_os = "linux"))]
            let canonical_parent = parent.canonicalize()?;
            #[cfg(not(target_os = "linux"))]
            let parent = canonical_parent.as_path();
            ensure!(
                path.starts_with(root)
                    || path.starts_with(parent),
                "config is outside allowed roots"
            );
            path
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => logical,
        Err(e) => return Err(e.into()),
    };
    let dir = open_root(path.parent().context("config directory")?)?;
    Ok(Target {
        dir,
        name: path.file_name().context("config filename")?.into(),
    })
}

impl UndoHistory {
    pub fn new(root: &Path, config: Option<&Path>) -> Result<Self> {
        Ok(Self {
            target: Mutex::new(locate(root, config)?),
            steps: Mutex::default(),
        })
    }

    pub fn adopt(&self, root: &Path, config: &Path) -> Result<()> {
        let target = locate(root, Some(config))?;
        let mut current = self.target.lock().expect("config target");
        *current = target;
        drop(current);
        let text = self.text()?;
        for step in self.steps.lock().expect("undo journal").iter_mut() {
            if step.config.is_none() {
                step.config.clone_from(&text);
            }
            if step.after_config.is_none() {
                step.after_config.clone_from(&text);
            }
        }
        Ok(())
    }

    fn open(&self, flags: OFlags) -> Result<Option<File>> {
        let target = self.target.lock().expect("config target");
        match openat(
            &target.dir,
            &target.name,
            flags | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::NONBLOCK,
            Mode::empty(),
        ) {
            Ok(fd) => {
                let file = File::from(fd);
                ensure!(
                    file.metadata()?.is_file(),
                    "project config is not a regular file"
                );
                Ok(Some(file))
            }
            Err(Errno::NOENT) => Ok(None),
            Err(e) => Err(e.into()),
        }
    }

    pub(super) fn text(&self) -> Result<Option<Arc<str>>> {
        self.open(OFlags::RDONLY)?
            .map(|mut f| {
                let mut text = String::new();
                f.read_to_string(&mut text)?;
                Ok(Arc::from(text))
            })
            .transpose()
    }

    fn replace(&self, expected: &str, text: &str) -> Result<()> {
        let file = self
            .open(OFlags::RDWR)?
            .ok_or_else(|| conflict(crate::tr!("catalog.config_changed")))?;
        if std::io::read_to_string(&file)? != expected {
            return Err(conflict(crate::tr!("catalog.config_changed")));
        }
        let permissions = file.metadata()?.permissions();
        drop(file);
        let target = self.target.lock().expect("config target");
        CatalogStore::install(
            &target.dir,
            &target.name,
            text.as_bytes(),
            true,
            Some(permissions),
        )
    }

    pub(super) fn commit_pair(
        &self,
        config: Option<(&str, &str)>,
        catalog: impl FnOnce() -> Result<()>,
    ) -> Result<()> {
        let Some((before, after)) = config else {
            return catalog();
        };
        self.replace(before, after)?;
        if let Err(error) = catalog() {
            self.replace(after, before).with_context(|| {
                format!("catalog write failed ({error:#}); could not restore config")
            })?;
            return Err(error);
        }
        Ok(())
    }

    pub(super) fn record(
        &self,
        catalog: CatalogUndo,
        config: Option<Arc<str>>,
        after_config: Option<Arc<str>>,
        after_revision: &str,
        tag: Option<String>,
    ) {
        self.push(Step {
            tag,
            catalog,
            config,
            after_config,
            after_revision: after_revision.into(),
            unit: None,
            trash_batch: None,
        });
    }

    pub(super) fn record_files(
        &self,
        catalog: CatalogUndo,
        config: Option<Arc<str>>,
        after_revision: &str,
        unit: MovedFiles,
    ) {
        self.push(Step {
            catalog,
            after_config: config.clone(),
            config,
            after_revision: after_revision.into(),
            unit: Some(Box::new(unit)),
            trash_batch: None,
            tag: None,
        });
    }

    pub(super) fn latest_is(&self, tag: &str) -> bool {
        self.steps.lock().expect("undo journal").back().is_some_and(|s| s.tag.as_deref() == Some(tag))
    }

    fn push(&self, step: Step) {
        let mut steps = self.steps.lock().expect("undo journal");
        if steps.len() == 50 {
            steps.pop_front();
        }
        steps.push_back(step);
    }
}

impl CatalogStore {
    pub(crate) fn discard_checkpoint(&self, dir: &File) -> Result<Option<DiscardCheckpoint>> {
        self.history.as_ref().map(|history| {
            Ok(DiscardCheckpoint {
                config: history.text()?,
                revision: self.bytes_at(dir)?.as_deref().map_or_else(|| "empty".into(), revision),
            })
        }).transpose()
    }

    pub(crate) fn record_discard(&self, checkpoint: Option<DiscardCheckpoint>, batch_id: String) {
        if let (Some(history), Some(checkpoint)) = (&self.history, checkpoint) {
            history.push(Step {
                tag: None,
                catalog: CatalogUndo::Unchanged,
                after_config: checkpoint.config.clone(),
                config: checkpoint.config,
                after_revision: checkpoint.revision,
                unit: None,
                trash_batch: Some(batch_id),
            });
        }
    }

    pub fn reinstate_discard(&self, discard: DiscardUndo) {
        self.record_discard(Some(discard.checkpoint), discard.batch_id);
    }

    pub fn undo<T>(&self, expected: Option<&str>, prepare: impl FnOnce(&str) -> Result<T>) -> Result<CatalogUndoResult<T>> {
        let history = self
            .history
            .as_ref()
            .context(crate::tr!("catalog.undo_not_enabled"))?;
        let changed = || conflict(crate::tr!("catalog.undo_changed"));
        let dir = match self.parent(false) {
            Ok(dir) => dir,
            Err(e) if super::absent(&e) => {
                return Err(if history.steps.lock().expect("undo journal").is_empty() {
                    conflict(crate::tr!("catalog.undo_empty"))
                } else {
                    changed()
                });
            }
            Err(e) => return Err(e),
        };
        let _lock = catalog_lock(&dir)?;
        let mut steps = history.steps.lock().expect("undo journal");
        let step = steps.back_mut().ok_or_else(|| conflict(crate::tr!("catalog.undo_empty")))?;
        let mut current = self.bytes_at(&dir)?;
        let current_rev = current.as_deref().map_or_else(|| "empty".into(), revision);
        super::check_revision(expected, &current_rev)?;
        if current_rev != step.after_revision
            || history.text().map_err(|_| changed())? != step.after_config
        {
            return Err(changed());
        }
        let config = step
            .after_config
            .as_deref()
            .zip(step.config.as_deref())
            .filter(|(a, b)| a != b);
        let prepared = config.map(|(_, text)| prepare(text)).transpose()?;
        let after_bytes = step.unit.is_some().then(|| current.clone());
        let restored = match &step.catalog {
            CatalogUndo::Unchanged => current_rev,
            CatalogUndo::Remove => "empty".into(),
            CatalogUndo::Replace { start, end, original } => {
                let bytes = current.as_mut().expect("verified catalog revision");
                bytes.splice(*start..*end, original.iter().copied());
                revision(bytes)
            }
        };
        let restore_catalog = || {
            let name = self.path.file_name().context("catalog filename")?;
            let result = match &step.catalog {
                CatalogUndo::Unchanged => Ok(()),
                CatalogUndo::Remove => {
                    unlinkat(&dir, name, AtFlags::empty()).map_err(std::io::Error::from)
                        .and_then(|()| sync_dir(&dir)).map_err(Into::into)
                }
                CatalogUndo::Replace { .. } => {
                    Self::install(&dir, name, current.as_deref().expect("restored catalog"), true, None)
                }
            };
            if let (Err(error), Some(after)) = (&result, &after_bytes) {
                let observed = self.bytes_at(&dir)?;
                let intended = match &step.catalog {
                    CatalogUndo::Unchanged => after.as_deref(),
                    CatalogUndo::Remove => None,
                    CatalogUndo::Replace { .. } => current.as_deref(),
                };
                if observed.as_deref() == intended {
                    match after.as_deref() {
                        Some(bytes) => Self::install(&dir, name, bytes, true, None),
                        None => unlinkat(&dir, name, AtFlags::empty())
                            .map_err(std::io::Error::from)
                            .and_then(|()| sync_dir(&dir))
                            .map_err(Into::into),
                    }.with_context(|| crate::tr!("rename.catalog_restore_failed", error = format!("{error:#}")))?;
                } else if observed.as_deref() != after.as_deref() {
                    return Err(changed());
                }
            }
            result
        };
        let moved_unit = step.unit.is_some();
        let discard = step.trash_batch.as_ref().map(|batch_id| DiscardUndo {
            batch_id: batch_id.clone(),
            checkpoint: DiscardCheckpoint {
                config: step.config.clone(),
                revision: step.after_revision.clone(),
            },
        });
        let restored_files = if let Some(unit) = &mut step.unit {
            unit.undo(restore_catalog)?
        } else {
            history.commit_pair(config, restore_catalog)?;
            Vec::new()
        };
        steps.pop_back();
        if !restored_files.is_empty() {
            for step in steps.iter_mut() {
                if let Some(unit) = &mut step.unit
                    && let MovedFiles::Asset(asset) = unit.as_mut() {
                    asset.refresh_restored(&restored_files);
                }
            }
        }
        Ok(CatalogUndoResult { revision: restored, prepared, moved_unit, discard })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::AssetMeta;
    use std::fs;

    #[test]
    fn note_history_retains_only_changes_and_restores_the_latest_fifty_steps() {
        let root = tempfile::tempdir().unwrap();
        let store = CatalogStore::new(root.path(), &Default::default(), None).unwrap();
        store.update(None, |c| {
            for i in 0..100 {
                c.assets.insert(format!("{i:03}.png"), AssetMeta::default());
            }
            Ok(())
        }).unwrap();
        let history = Arc::new(UndoHistory::new(root.path(), None).unwrap());
        let store = store.with_history(history.clone());
        let mut originals = Vec::new();
        for i in 0..51 {
            originals.push(fs::read(&store.path).unwrap());
            store.update(None, |c| {
                c.assets.get_mut("050.png").unwrap().review_note = format!("寫入 {i} {}", "λ".repeat(i % 5));
                Ok(())
            }).unwrap();
        }
        let retained: usize = history.steps.lock().unwrap().iter().map(|s| match &s.catalog {
            CatalogUndo::Replace { original, .. } => original.len(),
            _ => panic!("each edit changed an existing catalog"),
        }).sum();
        let full: usize = originals[1..].iter().map(Vec::len).sum();
        assert!(retained * 10 < full, "{retained} of {full}");
        for bytes in originals[1..].iter().rev() {
            store.undo(None, |_| Ok(())).unwrap();
            assert_eq!(fs::read(&store.path).unwrap(), *bytes);
        }
        assert!(store.undo(None, |_| Ok(())).is_err());
        assert_eq!(fs::read(&store.path).unwrap(), originals[1]);
    }

    #[test]
    fn undo_restores_noncanonical_v2_bytes_across_config_only_changes_and_conflicts() {
        let root = tempfile::tempdir().unwrap();
        let config = root.path().join("repograph.toml");
        let path = root.path().join("catalog.json");
        let old = b" { \"version\":2, \"assets\":{}, \"planned\":[], \"docs\":{} }";
        fs::write(&path, old).unwrap();
        fs::write(&config, "a = 1").unwrap();
        let store = CatalogStore::new(root.path(), &Default::default(), Some(&path)).unwrap()
            .with_history(Arc::new(UndoHistory::new(root.path(), None).unwrap()));
        let (rev, _) = store.update(None, |c| {
            c.assets.insert("art.png".into(), AssetMeta::default());
            Ok(())
        }).unwrap();
        let v3 = fs::read(&path).unwrap();
        store.edit_project(Some(&rev), |_, _| Ok(("a = 2".into(), crate::catalog::Edit::new((), false)))).unwrap();
        fs::write(&config, "a = 3").unwrap();
        assert!(store.undo(None, |_| Ok(())).is_err());
        assert_eq!(fs::read_to_string(&config).unwrap(), "a = 3");
        fs::write(&config, "a = 2").unwrap();
        assert!(store.undo(Some("empty"), |_| Ok(())).is_err());
        store.undo(Some(&rev), |_| Ok(())).unwrap();
        assert_eq!(fs::read_to_string(&config).unwrap(), "a = 1");
        assert_eq!(fs::read(&path).unwrap(), v3);
        fs::write(&path, b"external").unwrap();
        assert!(store.undo(None, |_| Ok(())).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"external");
        fs::write(&path, v3).unwrap();
        store.undo(Some(&rev), |_| Ok(())).unwrap();
        assert_eq!(fs::read(path).unwrap(), old);
    }
}
