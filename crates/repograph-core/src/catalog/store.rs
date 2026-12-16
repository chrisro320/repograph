mod clock;
mod history;
use super::Edit;
use crate::{access::checked, api::CatalogFile, config::ScanRules, error::DomainError};
use anyhow::{Context, Result, ensure};
pub use clock::CatalogClock;
pub use history::{CatalogUndoResult, DiscardUndo, UndoHistory};
use crate::platform_fs::{AtFlags, Errno, Mode, OFlags, catalog_lock, mkdirat, open_dir, openat, renameat, sync_dir, unlinkat};
use sha2::{Digest, Sha256};
use std::sync::Arc;
use std::{
    ffi::OsStr,
    fs::{self, File},
    io::{ErrorKind, Read, Write},
    path::{Path, PathBuf},
};

pub(crate) fn backup_path(path: &Path) -> PathBuf {
    let mut backup = path.as_os_str().to_owned();
    backup.push(".v2-backup.json");
    backup.into()
}

pub struct CatalogStore {
    pub path: PathBuf,
    root: Option<PathBuf>,
    history: Option<Arc<UndoHistory>>,
    undo_tag: Option<String>,
}
enum FileMove {
    Unit(crate::units::UnitMove),
    Asset(crate::rename::AssetRename),
}
struct Loaded {
    revision: String,
    catalog: CatalogFile,
    bytes: Option<Vec<u8>>,
    v2: bool,
}
fn revision(bytes: &[u8]) -> String {
    digest_revision(Sha256::digest(bytes))
}
fn digest_revision(digest: sha2::digest::Output<Sha256>) -> String {
    hex::encode(&digest[..8])
}
fn io(e: Errno) -> std::io::Error {
    e.into()
}
fn absent(e: &anyhow::Error) -> bool {
    e.downcast_ref::<std::io::Error>()
        .is_some_and(|e| e.kind() == ErrorKind::NotFound)
}
fn check_revision(expected: Option<&str>, current: &str) -> Result<()> {
    if expected.is_some_and(|r| r != current) {
        return Err(DomainError::Conflict(current.into()).into());
    }
    Ok(())
}
impl CatalogStore {
    pub fn new(root: &Path, rules: &ScanRules, override_path: Option<&Path>) -> Result<Self> {
        #[cfg(not(target_os = "linux"))]
        let canonical;
        #[cfg(not(target_os = "linux"))]
        let root = if override_path.is_none() { canonical = root.canonicalize()?; canonical.as_path() } else { root };
        Ok(match override_path {
            Some(p) => Self {
                path: std::path::absolute(p)?,
                root: None,
                history: None,
                undo_tag: None,
            },
            None => Self {
                path: checked(root, rules, ".repograph/catalog.json")?,
                root: Some(root.to_owned()),
                history: None,
                undo_tag: None,
            },
        })
    }
    pub fn tag_undo(mut self, tag: String) -> Self {
        self.undo_tag = Some(tag);
        self
    }
    pub fn latest_undo_is(&self, tag: &str) -> bool {
        self.history.as_ref().is_some_and(|h| h.latest_is(tag))
    }
    pub fn with_history(mut self, history: Arc<UndoHistory>) -> Self {
        self.history = Some(history);
        self
    }
    fn parent(&self, create: bool) -> Result<File> {
        let parent = self
            .path
            .parent()
            .context("catalog must have a parent directory")?;
        let Some(root) = &self.root else {
            if create {
                fs::create_dir_all(parent)?;
            }
            return Ok(open_dir(parent)?);
        };
        let mut dir = open_dir(root)?;
        let flags = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::CLOEXEC | OFlags::DIRECTORY;
        for name in parent.strip_prefix(root)?.iter() {
            let next = match openat(&dir, name, flags, Mode::empty()) {
                Err(Errno::NOENT) if create => {
                    match mkdirat(&dir, name, Mode::from_raw_mode(0o755)) {
                        Ok(()) | Err(Errno::EXIST) => (),
                        Err(e) => return Err(io(e).into()),
                    };
                    openat(&dir, name, flags, Mode::empty())
                }
                r => r,
            };
            dir = File::from(next.map_err(io)?);
        }
        Ok(dir)
    }
    fn open_at(&self, dir: &File) -> Result<Option<(File, fs::Metadata)>> {
        let name = self.path.file_name().context("missing catalog filename")?;
        let fd = match openat(
            dir,
            name,
            OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::CLOEXEC | OFlags::NONBLOCK,
            Mode::empty(),
        ) {
            Err(Errno::NOENT) => {
                return Ok(None);
            }
            r => r.map_err(io).context("open catalog")?,
        };
        let file = File::from(fd);
        let meta = file.metadata()?;
        ensure!(meta.is_file(), "catalog must be a regular file");
        Ok(Some((file, meta)))
    }
    fn bytes_at(&self, dir: &File) -> Result<Option<Vec<u8>>> {
        let Some((mut file, _)) = self.open_at(dir)? else {
            return Ok(None);
        };
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes)?;
        Ok(Some(bytes))
    }
    fn read_at(&self, dir: &File) -> Result<Loaded> {
        let Some(bytes) = self.bytes_at(dir)? else {
            return Ok(Loaded {
                revision: "empty".into(),
                catalog: CatalogFile::default(),
                bytes: None,
                v2: false,
            });
        };
        self.decode(bytes)
    }
    fn decode(&self, bytes: Vec<u8>) -> Result<Loaded> {
        #[derive(serde::Deserialize)]
        struct Version {
            version: u64,
        }
        let Version { version } = serde_json::from_slice(&bytes)
            .with_context(|| format!("parse catalog {}", self.path.display()))?;
        ensure!(
            matches!(version, 2 | 3),
            "{}: unsupported catalog version {version}; expected 2 or 3",
            self.path.display()
        );
        let catalog = if version == 2 {
            #[derive(serde::Deserialize)]
            struct V2 {
                planned: Vec<crate::api::PlannedEntry>,
                assets: std::collections::BTreeMap<String, crate::api::AssetMeta>,
                docs: std::collections::BTreeMap<String, crate::api::DocMeta>,
            }
            serde_json::from_slice(&bytes).map(
                |V2 {
                     planned,
                     assets,
                     docs,
                 }| CatalogFile {
                    planned,
                    assets,
                    docs,
                    ..CatalogFile::default()
                },
            )
        } else {
            serde_json::from_slice(&bytes)
        }
        .with_context(|| format!("parse catalog {}", self.path.display()))?;
        crate::sets::validate_catalog(&catalog)?;
        Ok(Loaded {
            revision: revision(&bytes),
            catalog,
            bytes: Some(bytes),
            v2: version == 2,
        })
    }
    pub fn read(&self) -> Result<(String, CatalogFile)> {
        match self.parent(false) {
            Ok(dir) => self.read_at(&dir).map(|s| (s.revision, s.catalog)),
            Err(e) if absent(&e) => Ok(("empty".into(), CatalogFile::default())),
            Err(e) => Err(e),
        }
    }
    pub fn with_locked_catalog<T>(
        &self,
        work: impl FnOnce(&CatalogFile, &File) -> Result<T>,
    ) -> Result<T> {
        let dir = self.parent(true)?;
        let _lock = catalog_lock(&dir)?;
        work(&self.read_at(&dir)?.catalog, &dir)
    }
    pub fn update<T>(
        &self,
        expected: Option<&str>,
        apply: impl FnOnce(&mut CatalogFile) -> Result<T>,
    ) -> Result<(String, T)> {
        self.transact(self.parent(true)?, expected, |c, _| {
            Ok((
                Edit {
                    item: apply(c)?,
                    changed: true,
                },
                None,
            ))
        })
        .map(|(revision, _, item)| (revision, item))
    }
    pub fn patch<T>(
        &self,
        expected: Option<&str>,
        apply: impl Fn(&mut CatalogFile) -> Result<Edit<T>>,
    ) -> Result<(String, T)> {
        self.patch_snapshot(expected, apply)
            .map(|(revision, _, item)| (revision, item))
    }
    pub fn patch_snapshot<T>(
        &self,
        expected: Option<&str>,
        apply: impl Fn(&mut CatalogFile) -> Result<Edit<T>>,
    ) -> Result<(String, CatalogFile, T)> {
        let dir = match self.parent(false) {
            Ok(dir) => dir,
            Err(e) if absent(&e) => {
                check_revision(expected, "empty")?;
                let mut catalog = CatalogFile::default();
                let edit = apply(&mut catalog)?;
                if !edit.changed {
                    return Ok(("empty".into(), catalog, edit.item));
                }
                self.parent(true)?
            }
            Err(e) => return Err(e),
        };
        self.transact(dir, expected, |c, _| Ok((apply(c)?, None)))
    }
    pub fn edit_project<T>(
        &self,
        expected: Option<&str>,
        apply: impl FnOnce(&str, &mut CatalogFile) -> Result<(String, Edit<T>)>,
    ) -> Result<(String, T)> {
        self.transact(self.parent(true)?, expected, |c, text| {
            let (next, edit) = apply(text.context(crate::tr!("catalog.no_config"))?, c)?;
            Ok((edit, Some(next)))
        })
        .map(|(rev, _, item)| (rev, item))
    }
    pub fn move_unit(
        &self,
        expected: &str,
        index: &crate::index::Index,
        input: &crate::units::UnitMoveInput,
    ) -> Result<(String, String, bool)> {
        self.history.as_ref().context(crate::tr!("catalog.unit_move_no_history"))?;
        self.transact_files(self.parent(true)?, Some(expected), |c, _| {
            let (id, unit) = crate::units::UnitMove::prepare(index, input, &self.path)?;
            let changed = match &unit {
                Some(unit) => unit.edit_catalog(c)?,
                None => false,
            };
            let moved = unit.is_some();
            Ok((Edit { item: (id, moved), changed }, None, unit.map(FileMove::Unit)))
        })
        .map(|(revision, _, (id, moved))| (revision, id, moved))
    }
    pub fn import_assets(
        &self,
        expected: &str,
        index: &crate::index::Index,
        category: Option<String>,
        batch: crate::rename::AssetImports,
    ) -> Result<(String, Vec<String>)> {
        self.history.as_ref().context(crate::tr!("catalog.unit_move_no_history"))?;
        self.transact_files(self.parent(true)?, Some(expected), |catalog, _| {
            let (paths, files) = batch.prepare(index, catalog, category)?;
            Ok((Edit::new(paths, true), None, Some(FileMove::Asset(files))))
        })
        .map(|(revision, _, paths)| (revision, paths))
    }
    pub fn rename_asset(
        &self,
        expected: &str,
        index: &crate::index::Index,
        input: &crate::api::RenameAssetInput,
    ) -> Result<(String, crate::api::RenameAssetResult, bool)> {
        self.history.as_ref().context(crate::tr!("catalog.unit_move_no_history"))?;
        self.transact_files(self.parent(true)?, Some(expected), |catalog, _| {
            let (result, rename) = crate::rename::AssetRename::prepare(index, input)?;
            let changed = match &rename {
                Some(rename) => rename.edit_catalog(catalog)?,
                None => false,
            };
            let moved = rename.is_some();
            Ok((Edit { item: (result, moved), changed }, None, rename.map(FileMove::Asset)))
        })
        .map(|(revision, _, (result, moved))| (revision, result, moved))
    }
    fn transact<T>(
        &self,
        dir: File,
        expected: Option<&str>,
        apply: impl FnOnce(&mut CatalogFile, Option<&str>) -> Result<(Edit<T>, Option<String>)>,
    ) -> Result<(String, CatalogFile, T)> {
        self.transact_files(dir, expected, |catalog, config| {
            let (edit, next) = apply(catalog, config)?;
            Ok((edit, next, None))
        })
    }
    fn transact_files<T>(
        &self,
        dir: File,
        expected: Option<&str>,
        apply: impl FnOnce(&mut CatalogFile, Option<&str>) -> Result<(Edit<T>, Option<String>, Option<FileMove>)>,
    ) -> Result<(String, CatalogFile, T)> {
        let _lock = catalog_lock(&dir).context("lock catalog directory")?;
        let Loaded {
            revision: current,
            mut catalog,
            bytes: original,
            v2,
        } = self.read_at(&dir)?;
        check_revision(expected, &current)?;
        let before = self
            .history
            .as_ref()
            .map(|h| h.text())
            .transpose()?
            .flatten();
        let (Edit { item, changed }, next, unit) = apply(&mut catalog, before.as_deref())?;
        let next = next.filter(|text| Some(text.as_str()) != before.as_deref());
        if !changed && next.is_none() && unit.is_none() {
            return Ok((current, catalog, item));
        }
        let bytes = changed
            .then(|| -> Result<_> {
                ensure!(catalog.version == 3, "writes require catalog version 3");
                crate::sets::validate_catalog(&catalog)?;
                catalog.planned.sort_by_cached_key(|p| {
                    chrono::DateTime::parse_from_rfc3339(&p.created_at).ok()
                });
                let mut value = serde_json::to_value(&catalog)?;
                value.sort_all_objects();
                let mut bytes = serde_json::to_vec_pretty(&value)?;
                bytes.push(b'\n');
                Ok(bytes)
            })
            .transpose()?
            .filter(|bytes| original.as_ref() != Some(bytes));
        if bytes.is_none() && next.is_none() && unit.is_none() {
            return Ok((current, catalog, item));
        }
        let filename = self.path.file_name().context("missing catalog filename")?;
        let install = || -> Result<()> {
            if let Some(bytes) = &bytes {
                if v2 {
                    let backup = backup_path(Path::new(filename));
                    Self::install(
                        &dir,
                        backup.as_os_str(),
                        original.as_deref().expect("v2 bytes"),
                        false,
                        None,
                    )?;
                }
                if let Err(error) = Self::install(&dir, filename, bytes, true, None) {
                    let observed = self.bytes_at(&dir)?;
                    if observed.as_deref() == Some(bytes.as_slice()) {
                        let restored = match original.as_deref() {
                            Some(before) => Self::install(&dir, filename, before, true, None),
                            None => unlinkat(&dir, filename, AtFlags::empty())
                                .map_err(io)
                                .and_then(|()| sync_dir(&dir))
                                .map_err(Into::into),
                        };
                        restored.with_context(|| crate::tr!("rename.catalog_restore_failed", error = format!("{error:#}")))?;
                    } else if observed.as_deref() != original.as_deref() {
                        return Err(crate::error::conflict(crate::tr!("rename.catalog_changed")));
                    }
                    return Err(error);
                }
            }
            Ok(())
        };
        let after_revision = bytes.as_deref().map_or(current, revision);
        if let Some(history) = &self.history {
            if let Some(unit) = unit {
                let moved = match unit {
                    FileMove::Unit(unit) => history::MovedFiles::Unit(unit.commit(install)?),
                    FileMove::Asset(asset) => history::MovedFiles::Asset(asset.commit(install)?),
                };
                let undo = history::CatalogUndo::capture(original, bytes.as_deref());
                history.record_files(undo, before, &after_revision, moved);
            } else {
                history.commit_pair(before.as_deref().zip(next.as_deref()), install)?;
                let after = next.map(Arc::from).or_else(|| before.clone());
                let undo = history::CatalogUndo::capture(original, bytes.as_deref());
                history.record(undo, before, after, &after_revision, self.undo_tag.clone());
            }
        } else {
            install()?;
        }
        Ok((after_revision, catalog, item))
    }
    pub(crate) fn install(
        dir: &File,
        filename: &OsStr,
        bytes: &[u8],
        replace: bool,
        permissions: Option<fs::Permissions>,
    ) -> Result<()> {
        let name = format!(".repograph-{}.tmp", uuid::Uuid::new_v4().simple());
        let mut tmp = File::from(
            openat(
                dir,
                &name,
                OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::CLOEXEC,
                Mode::from_raw_mode(0o600),
            )
            .map_err(io)?,
        );
        let install = || -> Result<()> {
            if let Some(mode) = permissions {
                tmp.set_permissions(mode)?;
            }
            tmp.write_all(bytes)?;
            tmp.sync_all()?;
            drop(tmp);
            if replace {
                renameat(dir, &name, dir, filename).map_err(io)?;
            } else {
                #[cfg(unix)]
                let backup = crate::platform_fs::linkat(dir, &name, dir, filename, AtFlags::empty());
                #[cfg(windows)]
                let backup = crate::platform_fs::renameat_with(dir, &name, dir, filename, crate::platform_fs::RenameFlags::NOREPLACE);
                match backup {
                    Ok(()) => {
                        #[cfg(unix)]
                        unlinkat(dir, &name, AtFlags::empty()).map_err(io)?;
                    },
                    Err(Errno::EXIST) => {
                        let existing = File::from(
                            openat(
                                dir,
                                filename,
                                OFlags::RDONLY
                                    | OFlags::NOFOLLOW
                                    | OFlags::NONBLOCK
                                    | OFlags::CLOEXEC,
                                Mode::empty(),
                            )
                            .map_err(io)?,
                        );
                        ensure!(
                            existing.metadata()?.is_file(),
                            "catalog backup must be a regular file"
                        );
                        unlinkat(dir, &name, AtFlags::empty()).map_err(io)?;
                    }
                    Err(e) => return Err(io(e).into()),
                }
            }
            sync_dir(dir)?;
            Ok(())
        };
        if let Err(e) = install() {
            let _ = unlinkat(dir, &name, AtFlags::empty());
            return Err(e);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::{AssetMeta, PlannedInput, Priority};
    #[test]
    fn sorted_atomic_roundtrip_and_revision_conflict() {
        let temp = tempfile::tempdir().unwrap();
        let store = CatalogStore {
            root: None,
            history: None,
            undo_tag: None,
            path: temp.path().join("nested/catalog.json"),
        };
        assert_eq!(store.read().unwrap().0, "empty");
        assert!(!store.path.exists());
        let (rev, ()) = store
            .update(Some("empty"), |c| {
                for key in ["z.png", "a.png"] {
                    c.assets.insert(key.into(), AssetMeta::default());
                }
                let config = crate::config::Config::default();
                for title in ["later", "earlier"] {
                    c.add(
                        temp.path(),
                        &config,
                        PlannedInput {
                            title: title.into(),
                            category: None,
                            target_path: "x/new.png".into(),
                            used_in_hint: "".into(),
                            prompt_brief: "".into(),
                            priority: Priority::Normal,
                            note: String::new(),
                        },
                    )?;
                }
                c.planned[0].created_at = "2026-01-02T00:00:00Z".into();
                c.planned[1].created_at = "2026-01-01T00:00:00Z".into();
                Ok(())
            })
            .unwrap();
        let bytes = fs::read_to_string(&store.path).unwrap();
        assert!(
            bytes.starts_with("{\n  \"assets\": {\n    \"a.png\": {\n      \"category\": null,")
        );
        assert!(bytes.ends_with("\n"));
        assert_eq!(rev.len(), 16);
        assert_eq!(rev, revision(bytes.as_bytes()));
        let (again, c) = store.read().unwrap();
        assert_eq!(again, rev);
        assert_eq!(c.planned[0].title, "earlier");
        let err = store.update(Some("empty"), |_| Ok(())).unwrap_err();
        assert_eq!(
            err.downcast_ref::<DomainError>(),
            Some(&DomainError::Conflict(rev.clone()))
        );
        assert_eq!(fs::read_to_string(&store.path).unwrap(), bytes);
    }
    #[test]
    fn replacement_keeps_the_previous_content_in_a_hard_link() {
        let d = tempfile::tempdir().unwrap();
        let path = d.path().join("catalog.json");
        let store = CatalogStore::new(d.path(), &ScanRules::default(), Some(&path)).unwrap();
        store.update(None, |_| Ok(())).unwrap();
        let old = d.path().join("previous.json");
        fs::hard_link(&path, &old).unwrap();
        let before = fs::read(&old).unwrap();
        store.update(None, |catalog| {
            catalog.assets.insert("new.png".into(), AssetMeta::default());
            Ok(())
        }).unwrap();
        assert_eq!(fs::read(old).unwrap(), before);
        assert_ne!(fs::read(path).unwrap(), before);
    }

    #[test]
    fn concurrent_writers_reread_under_the_same_lock() {
        let temp = tempfile::tempdir().unwrap();
        let store = CatalogStore {
            root: None,
            history: None,
            undo_tag: None,
            path: temp.path().join("catalog.json"),
        };
        std::thread::scope(|scope| {
            for i in 0..12 {
                let store = &store;
                scope.spawn(move || {
                    store
                        .update(None, |c| {
                            c.assets.insert(format!("{i}.png"), AssetMeta::default());
                            Ok(())
                        })
                        .unwrap()
                });
            }
        });
        assert_eq!(store.read().unwrap().1.assets.len(), 12);
    }
}
#[cfg(test)]
mod pin_tests {
    use super::*;
    #[test]
    fn replacement_parent_does_not_redirect_catalog_transaction() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("catalog");
        fs::create_dir(&p).unwrap();
        let store =
            CatalogStore::new(d.path(), &ScanRules::default(), Some(&p.join("file.json"))).unwrap();
        let result = store.update(None, |_| {
            fs::rename(&p, d.path().join("original"))?;
            fs::create_dir(&p)?;
            Ok(())
        });
        let installed = d.path().join("original/file.json").is_file();
        #[cfg(unix)]
        result.as_ref().unwrap();
        assert_eq!(result.is_ok(), installed);
        assert!(!p.join("file.json").exists());
    }
}
