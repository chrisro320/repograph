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

struct Step {
    tag: Option<String>,
    catalog: Option<Vec<u8>>,
    config: Option<Arc<str>>,
    after_config: Option<Arc<str>>,
    after_revision: String,
    unit: Option<Box<crate::units::MovedUnit>>,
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
        catalog: Option<Vec<u8>>,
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
        });
    }

    pub(super) fn record_unit(
        &self,
        catalog: Option<Vec<u8>>,
        config: Option<Arc<str>>,
        after_revision: &str,
        unit: crate::units::MovedUnit,
    ) {
        self.push(Step {
            catalog,
            after_config: config.clone(),
            config,
            after_revision: after_revision.into(),
            unit: Some(Box::new(unit)),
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
    pub fn undo<T>(&self, expected: Option<&str>, prepare: impl FnOnce(&str) -> Result<T>) -> Result<(String, Option<T>, bool)> {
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
        let step = steps.back().ok_or_else(|| conflict(crate::tr!("catalog.undo_empty")))?;
        let current = self.bytes_at(&dir)?;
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
        let restored = step
            .catalog
            .as_deref()
            .map_or_else(|| "empty".into(), revision);
        let restore_catalog = || {
            if current_rev == restored {
                return Ok(());
            }
            let name = self.path.file_name().context("catalog filename")?;
            if let Some(bytes) = &step.catalog {
                Self::install(&dir, name, bytes, true, None)
            } else {
                unlinkat(&dir, name, AtFlags::empty())?;
                Ok(sync_dir(&dir)?)
            }
        };
        let moved_unit = step.unit.is_some();
        if let Some(unit) = &step.unit {
            unit.undo(restore_catalog)?;
        } else {
            history.commit_pair(config, restore_catalog)?;
        }
        steps.pop_back();
        Ok((restored, prepared, moved_unit))
    }
}
