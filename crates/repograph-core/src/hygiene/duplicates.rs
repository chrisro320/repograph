use crate::{
    api::DuplicateGroup,
    scan::{FileEntry, Repo},
};
use anyhow::{Context, Result, ensure};
use rayon::prelude::*;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    io::Read,
    sync::atomic::{AtomicBool, AtomicUsize, Ordering},
};
pub(super) fn candidates(repo: &Repo) -> Vec<&FileEntry> {
    let mut counts = HashMap::new();
    for f in &repo.files {
        *counts.entry(f.size).or_insert(0usize) += 1;
    }
    repo.files
        .iter()
        .filter(|f| f.size != 0 && counts[&f.size] > 1)
        .collect()
}

pub(super) fn duplicates(
    repo: &Repo,
    candidates: &[&FileEntry],
    done: &AtomicUsize,
    cancelled: &AtomicBool,
) -> Result<Vec<DuplicateGroup>> {
    // Size-singletons were removed without opening them. Stream each remaining file
    // once; common copies on this target are real matches, not prefix collisions.
    let hashes: Result<Vec<Option<[u8; 32]>>> = candidates
        .par_iter()
        .map_init(
            || vec![0u8; 64 * 1024],
            |buf, f| {
                ensure!(
                    !cancelled.load(Ordering::Relaxed),
                    "superseded hygiene generation"
                );
                let mut disk = match repo.open(&f.path) {
                    Err(e) if crate::error::vanished(&e) => {
                        done.fetch_add(1, Ordering::Relaxed);
                        return Ok(None);
                    }
                    r => r.with_context(|| format!("hash {}", f.path))?,
                };
                if crate::identity::Identity::of(&disk.metadata()?) != f.identity {
                    done.fetch_add(1, Ordering::Relaxed);
                    return Ok(None);
                }
                let mut h = Sha256::new();
                let mut bytes = 0;
                loop {
                    ensure!(
                        !cancelled.load(Ordering::Relaxed),
                        "superseded hygiene generation"
                    );
                    let n = disk.read(buf)?;
                    if n == 0 {
                        break;
                    }
                    h.update(&buf[..n]);
                    bytes += n as u64;
                }
                let unchanged = bytes == f.size
                    && crate::identity::Identity::of(&disk.metadata()?) == f.identity
                    && std::fs::metadata(repo.disk(&f.path)?)
                        .is_ok_and(|m| crate::identity::Identity::of(&m) == f.identity);
                done.fetch_add(1, Ordering::Relaxed);
                Ok(unchanged.then(|| h.finalize().into()))
            },
        )
        .collect();
    let mut groups: HashMap<_, Vec<&FileEntry>> = HashMap::new();
    for (hash, f) in hashes?.into_iter().zip(candidates) {
        if let Some(hash) = hash {
            groups.entry((f.size, hash)).or_default().push(*f);
        }
    }
    let mut duplicates: Vec<_> = groups
        .into_iter()
        .filter(|(_, files)| files.len() > 1)
        .map(|((size, hash), fs)| DuplicateGroup {
            hash: hex::encode(hash),
            size,
            wasted: size * (fs.len() - 1) as u64,
            paths: fs.into_iter().map(|f| f.path.clone()).collect(), // inventory order is lexical
        })
        .collect();
    duplicates.sort_unstable_by(|a, b| {
        b.wasted
            .cmp(&a.wasted)
            .then_with(|| a.paths[0].cmp(&b.paths[0]))
    });
    Ok(duplicates)
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Settings;
    #[test]
    fn cancellation_stops_before_open_and_same_size_replacement_is_skipped() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path();
        for p in ["a", "b"] {
            std::fs::write(root.join(p), b"abc").unwrap();
        }
        let repo = Repo::scan(root.into(), Settings::inferred(root).unwrap()).unwrap();
        let done = AtomicUsize::new(0);
        let cancel = AtomicBool::new(true);
        let c = candidates(&repo);
        assert!(duplicates(&repo, &c, &done, &cancel).is_err());
        assert_eq!(done.load(Ordering::SeqCst), 0);
        cancel.store(false, Ordering::SeqCst);
        std::fs::write(root.join("replacement"), b"abc").unwrap();
        std::fs::rename(root.join("replacement"), root.join("a")).unwrap();
        assert!(duplicates(&repo, &c, &done, &cancel).unwrap().is_empty());
    }
}
