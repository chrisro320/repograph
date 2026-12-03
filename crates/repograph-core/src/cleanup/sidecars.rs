use super::disk;
use crate::{
    identity::Identity,
    scan::{FileEntry, Repo},
};
use anyhow::Result;

fn names<'a>(repo: &'a Repo, path: &'a str) -> impl Iterator<Item = String> + 'a {
    repo.settings
        .config
        .cleanup
        .sidecars
        .iter()
        .map(move |s| s.replace("{path}", path))
}
pub(super) fn indexed<'a>(repo: &'a Repo, path: &'a str) -> impl Iterator<Item = &'a FileEntry> {
    repo.settings
        .config
        .cleanup
        .sidecars
        .iter()
        .filter_map(move |template| {
            let (prefix, suffix) = template.split_once("{path}")?;
            // Compare against the virtual concatenation; listing the gallery must
            // not construct a path string for every absent companion of every file.
            let pos = repo
                .files
                .binary_search_by(|f| {
                    f.path
                        .bytes()
                        .cmp(prefix.bytes().chain(path.bytes()).chain(suffix.bytes()))
                })
                .ok()?;
            Some(&repo.files[pos])
        })
}

pub(super) fn on_disk(repo: &Repo, path: &str) -> Result<Vec<(String, Identity, u64)>> {
    let mut out = Vec::new();
    for name in names(repo, path) {
        disk::original(&name)?;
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
