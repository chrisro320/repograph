use super::{FileEntry, Repo};
use crate::{access, config::ScanRules, error::DomainError, identity::Identity};
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    io::Read,
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
};

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct ContentHash(#[serde(with = "hex::serde")] pub(crate) [u8; 32]);

impl std::fmt::Display for ContentHash {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        for byte in &self.0 {
            write!(f, "{byte:02x}")?;
        }
        Ok(())
    }
}

impl ContentHash {
    pub(crate) fn of(bytes: &[u8]) -> Self {
        Self(Sha256::digest(bytes).into())
    }

    pub(crate) fn live(
        root: &Path,
        rules: &ScanRules,
        path: &str,
        file: Option<&FileEntry>,
    ) -> Result<Self> {
        read(root, rules, path, file, false, &AtomicBool::new(false))?
            .ok_or_else(|| DomainError::SourceChanged(path.into()).into())
    }
}

fn read(
    root: &Path,
    rules: &ScanRules,
    path: &str,
    file: Option<&FileEntry>,
    snapshot: bool,
    cancel: &AtomicBool,
) -> Result<Option<ContentHash>> {
    let linked = file.and_then(|f| f.linked.as_ref().map(|link| (link, f)));
    let mut disk = match linked {
        Some((link, f)) => link.open(root, f)?,
        None => access::open(root, rules, path)?,
    };
    let id = Identity::file(&disk)?;
    let same = file.filter(|f| f.identity == id);
    if snapshot && same.is_none() {
        return Ok(None);
    }
    if let Some(hash) = same.and_then(|f| f.sha256.get()) {
        return Ok(Some(*hash));
    }
    if same.is_some_and(|f| f.private_key)
        || same.is_none_or(|f| f.verify_pem) && super::private_file(&disk)?
    {
        if snapshot { return Ok(None); }
        return Err(crate::error::missing(crate::tr!("scan.private_hash")));
    }
    let mut digest = Sha256::new();
    let mut buf = [0; 64 * 1024];
    loop {
        ensure!(
            !cancel.load(Ordering::Relaxed),
            "superseded hygiene generation"
        );
        let n = disk.read(&mut buf)?;
        if n == 0 {
            break;
        }
        digest.update(&buf[..n]);
    }
    let current = match linked {
        Some((link, f)) => link.open(root, f).is_ok(),
        None => Identity::path(&access::checked(root, rules, path)?).is_ok_and(|m| m == id),
    };
    if Identity::file(&disk)? != id || !current {
        return Ok(None);
    }
    let hash = ContentHash(digest.finalize().into());
    if let Some(f) = same {
        let _ = f.sha256.set(hash);
    }
    Ok(Some(hash))
}

impl Repo {
    pub(crate) fn indexed_hash(
        &self,
        f: &FileEntry,
        cancel: &AtomicBool,
    ) -> Result<Option<ContentHash>> {
        ensure!(
            !cancel.load(Ordering::Relaxed),
            "superseded hygiene generation"
        );
        if f.private_key { return Ok(None); }
        if !f.is_linked() && let Some(hash) = f.sha256.get() {
            return Ok(Some(*hash));
        }
        match read(
            &self.root,
            &self.settings.config.scan,
            &f.path,
            Some(f),
            true,
            cancel,
        ) {
            Err(e) if crate::error::vanished(&e) => Ok(None),
            result => result,
        }
    }
    pub fn unchanged(&self, file: &FileEntry) -> bool {
        self.disk(&file.path).ok().and_then(|p| Identity::path(&p).ok())
            .is_some_and(|m| m == file.identity)
    }
    pub fn hash(&self, f: &FileEntry) -> Option<ContentHash> {
        self.indexed_hash(f, &AtomicBool::new(false)).ok().flatten()
    }
    pub fn live_hash(&self, path: &str) -> Result<ContentHash> {
        ContentHash::live(
            &self.root,
            &self.settings.config.scan,
            path,
            self.file(path),
        )
    }
    pub fn reuse_hashes(&self, previous: &Self) {
        for old in &previous.files {
            if let Some(hash) = old.sha256.get()
                && let Some(f) = self.file(&old.path)
                && f.identity == old.identity
            {
                let _ = f.sha256.set(*hash);
            }
        }
    }
}
