use super::{CatalogStore, absent, digest_revision};
use anyhow::Result;
use sha2::{Digest, Sha256};
use crate::identity::Identity;
use std::io;


#[derive(Default)]
pub struct CatalogClock {
    stamp: Option<Identity>,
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
        let stamp = opened.as_ref().map(|(file, _)| Identity::file(file)).transpose()?;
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
