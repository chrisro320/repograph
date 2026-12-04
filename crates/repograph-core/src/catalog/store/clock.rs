use super::{CatalogStore, absent, digest_revision};
use anyhow::Result;
use sha2::{Digest, Sha256};
use std::{fs::Metadata, io, os::unix::fs::MetadataExt};

#[derive(PartialEq)]
struct Stamp {
    device: u64,
    inode: u64,
    len: u64,
    ctime: (i64, i64),
}
impl From<&Metadata> for Stamp {
    fn from(m: &Metadata) -> Self {
        Self { device: m.dev(), inode: m.ino(), len: m.len(), ctime: (m.ctime(), m.ctime_nsec()) }
    }
}

/// Samples the actual catalog, including atomic replacements and a previously missing parent.
/// Unchanged polls only stat the opened file; the revision matches read/write receipts.
#[derive(Default)]
pub struct CatalogClock {
    stamp: Option<Stamp>,
    revision: Option<String>,
    version: u64,
}
impl CatalogClock {
    pub fn version(&self) -> u64 {
        self.version
    }
    pub fn sample(&mut self, store: &CatalogStore) -> Result<(u64, &str)> {
        let opened = match store.parent(false) {
            Ok(dir) => store.open_at(&dir)?,
            Err(e) if absent(&e) => None,
            Err(e) => return Err(e),
        };
        let stamp = opened.as_ref().map(|(_, meta)| Stamp::from(meta));
        if self.stamp != stamp {
            let revision = if let Some((mut file, _)) = opened {
                let mut digest = Sha256::new();
                io::copy(&mut file, &mut digest)?;
                Some(digest_revision(digest.finalize()))
            } else {
                None
            };
            if revision != self.revision {
                self.version += 1;
                self.revision = revision;
            }
            self.stamp = stamp;
        }
        Ok((self.version, self.revision.as_deref().unwrap_or("empty")))
    }
}
