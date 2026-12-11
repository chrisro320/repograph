use super::{CatalogStore, absent, digest_revision};
use crate::{api::CatalogFile, identity::Identity};
use anyhow::Result;
use sha2::{Digest, Sha256};
use std::{fs::File, io::{self, Read}, sync::Arc};

#[derive(Default)]
pub struct CatalogClock {
    stamp: Option<Identity>,
    revision: Option<String>,
    version: u64,
    snapshot: Option<Arc<CatalogFile>>,
}

impl CatalogClock {
    pub fn version(&self) -> u64 {
        self.version
    }

    fn open(store: &CatalogStore) -> Result<(Option<File>, Option<Identity>)> {
        let opened = match store.parent(false) {
            Ok(dir) => store.open_at(&dir)?,
            Err(e) if absent(&e) => None,
            Err(e) => return Err(e),
        };
        let Some((file, _)) = opened else { return Ok((None, None)) };
        let stamp = Identity::file(&file)?;
        Ok((Some(file), Some(stamp)))
    }

    fn observe(&mut self, stamp: Option<Identity>, revision: Option<String>) {
        if self.revision != revision {
            self.version += 1;
            self.revision = revision;
            self.snapshot = None;
        }
        self.stamp = stamp;
    }

    pub fn sample(&mut self, store: &CatalogStore) -> Result<(u64, &str)> {
        let (file, stamp) = Self::open(store)?;
        if self.stamp != stamp {
            let revision = if let Some(mut file) = file {
                let mut digest = Sha256::new();
                io::copy(&mut file, &mut digest)?;
                Some(digest_revision(digest.finalize()))
            } else {
                None
            };
            self.observe(stamp, revision);
        }
        Ok((self.version, self.revision.as_deref().unwrap_or("empty")))
    }

    pub fn read(&mut self, store: &CatalogStore) -> Result<(String, Arc<CatalogFile>)> {
        let (file, stamp) = Self::open(store)?;
        if self.stamp != stamp || self.snapshot.is_none() {
            let (revision, catalog) = if let Some(mut file) = file {
                let mut bytes = Vec::new();
                file.read_to_end(&mut bytes)?;
                let loaded = store.decode(bytes)?;
                (Some(loaded.revision), loaded.catalog)
            } else {
                (None, CatalogFile::default())
            };
            self.observe(stamp, revision);
            self.snapshot = Some(Arc::new(catalog));
        }
        Ok((self.revision.as_deref().unwrap_or("empty").into(), self.snapshot.as_ref().unwrap().clone()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{api::AssetMeta, catalog::UndoHistory};
    use std::{fs, sync::Mutex};

    #[test]
    fn readers_share_a_generation_but_writes_undo_and_external_edits_are_visible() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("catalog.json");
        let open = || CatalogStore::new(root.path(), &Default::default(), Some(&path)).unwrap();
        let store = open().with_history(Arc::new(UndoHistory::new(root.path(), None).unwrap()));
        let clock = Mutex::new(CatalogClock::default());
        let read = || clock.lock().unwrap().read(&open()).unwrap();
        let empty = read();
        assert_eq!(empty.0, "empty");
        assert!(!path.exists());
        let (revision, _) = store.update(None, |c| {
            c.assets.insert("one.png".into(), AssetMeta::default());
            Ok(())
        }).unwrap();
        let first = std::thread::scope(|scope| {
            let handles: Vec<_> = (0..8).map(|_| scope.spawn(read)).collect();
            let mut results = handles.into_iter().map(|h| h.join().unwrap());
            let first = results.next().unwrap();
            for (rev, catalog) in results {
                assert_eq!(rev, revision);
                assert!(Arc::ptr_eq(&catalog, &first.1));
            }
            first
        });
        assert_eq!(clock.lock().unwrap().sample(&store).unwrap(), (1, revision.as_str()));
        assert!(empty.1.assets.is_empty());
        store.undo(Some(&revision), |_| Ok(())).unwrap();
        assert_eq!(read().0, "empty");
        assert!(first.1.assets.contains_key("one.png"));
        let original = r#"{"version":3,"planned":[],"assets":{},"docs":{},"sets":{}}"#;
        fs::write(&path, original).unwrap();
        let external = read();
        assert!(external.1.assets.is_empty());
        fs::write(&path, format!("{original} ")).unwrap();
        let changed = read();
        assert_ne!(external.0, changed.0);
        assert!(store.update(Some(&external.0), |_| Ok(())).is_err());
        fs::write(&path, b"invalid").unwrap();
        assert!(clock.lock().unwrap().read(&store).is_err());
        assert!(clock.lock().unwrap().sample(&store).is_ok());
        assert!(clock.lock().unwrap().read(&store).is_err());
        fs::remove_file(&path).unwrap();
        assert_eq!(read().0, "empty");
    }
}
