use super::disk;
use crate::{
    identity::Identity,
    scan::{FileEntry, Repo},
};
use anyhow::Result;

pub(super) fn stem(path: &str) -> &str {
    let extension = std::path::Path::new(path).extension();
    extension.map_or(path, |ext| &path[..path.len() - ext.len() - 1])
}

fn parts<'a>(template: &'a str, path: &'a str) -> Option<(&'a str, &'a str, &'a str)> {
    let (prefix, value, suffix) = if let Some((prefix, suffix)) = template.split_once("{path}") {
        (prefix, path, suffix)
    } else {
        let (prefix, suffix) = template.split_once("{stem}")?;
        (prefix, stem(path), suffix)
    };
    (prefix.bytes().chain(value.bytes()).chain(suffix.bytes()).ne(path.bytes()))
        .then_some((prefix, value, suffix))
}

pub(super) fn names<'a>(templates: &'a [String], path: &'a str) -> impl Iterator<Item = String> + 'a {
    templates.iter().filter_map(move |s| {
        let (prefix, value, suffix) = parts(s, path)?;
        Some([prefix, value, suffix].concat())
    })
}
pub(crate) fn indexed<'a>(repo: &'a Repo, path: &'a str) -> impl Iterator<Item = &'a FileEntry> {
    repo.settings
        .config
        .cleanup
        .sidecars
        .iter()
        .filter_map(move |template| {
            let (prefix, value, suffix) = parts(template, path)?;
            let pos = repo
                .files
                .binary_search_by(|f| {
                    f.path
                        .bytes()
                        .cmp(prefix.bytes().chain(value.bytes()).chain(suffix.bytes()))
                })
                .ok()?;
            Some(&repo.files[pos])
        })
}

pub(super) fn on_disk(repo: &Repo, path: &str) -> Result<Vec<(String, Identity, u64)>> {
    let mut out = Vec::new();
    for name in names(&repo.settings.config.cleanup.sidecars, path) {
        disk::original(&name)?;
        match std::fs::symlink_metadata(repo.root.join(&name)) {
            Ok(_) => (),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(e.into()),
        }
        disk::ordinary(&repo.root, &repo.settings, &name)?;
        let file = repo.open(&name)?;
        out.push((name, Identity::file(&file)?, file.metadata()?.len()));
    }
    Ok(out)
}
