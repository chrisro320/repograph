use super::disk;
use crate::{
    identity::Identity,
    scan::{FileEntry, Repo},
};
use anyhow::Result;

const SUFFIXES: [&str; 2] = [".import", ".uid"];

pub(super) fn primary(path: &str) -> Option<&str> {
    SUFFIXES.iter().find_map(|s| path.strip_suffix(s))
}

/// The inventory is sorted. Only inspect the adjacent names sharing the primary's prefix.
pub(super) fn indexed<'a>(repo: &'a Repo, path: &'a str) -> impl Iterator<Item = &'a FileEntry> {
    let start = repo.files.partition_point(|f| f.path.as_ref() <= path);
    repo.files[start..]
        .iter()
        .take_while(move |f| f.path.starts_with(path))
        .filter(move |f| primary(&f.path) == Some(path))
}

pub(super) fn on_disk(repo: &Repo, path: &str) -> Result<Vec<(String, Identity, u64)>> {
    let mut out = Vec::new();
    for suffix in SUFFIXES {
        let name = format!("{path}{suffix}");
        match std::fs::symlink_metadata(repo.root.join(&name)) {
            Ok(_) => (),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(e.into()),
        }
        disk::ordinary(&repo.root, &repo.settings, &name)?;
        let m = repo.open(&name)?.metadata()?;
        out.push((name, Identity::of(&m), m.len()));
    }
    Ok(out)
}
