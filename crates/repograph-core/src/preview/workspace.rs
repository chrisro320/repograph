use super::{PreviewerDescription, extension, matches_extension, skipped};
use super::files::{directory, directory_beneath, regular_beneath};
use crate::{error::invalid, paths::normalize};
use anyhow::{Context, Result, ensure};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, FileTimes, Metadata},
    io::{self, ErrorKind},
    os::unix::fs::symlink,
    path::{Path, PathBuf},
};
use tempfile::{Builder, NamedTempFile};

pub struct Scene {
    pub path: String,
    pub root: String,
    pub relative: PathBuf,
    pub(crate) disk_root: PathBuf,
}

impl Scene {
    pub fn locate(repo: &Path, input: &str, desc: &PreviewerDescription) -> Result<Self> {
        let path = normalize(input).map_err(|_| invalid("請選擇專案內的場景檔。"))?;
        if !matches_extension(extension(&path), &desc.scene_extensions) {
            return Err(invalid("這個檔案格式不支援場景預覽，請選擇其他場景檔。"));
        }
        let disk = checked_file(repo, &path)?;
        let disk_root = project_root(repo, &disk, &desc.root_marker)
            .ok_or_else(|| invalid(format!("找不到場景所屬的預覽根目錄（缺少 {}）。", desc.root_marker)))?;
        Ok(Self {
            path: path.into_owned(),
            root: disk_root.strip_prefix(repo)?.to_str().context("無法辨識場景根目錄名稱")?.into(),
            relative: disk.strip_prefix(disk_root)?.to_owned(),
            disk_root: disk_root.to_owned(),
        })
    }

    pub(crate) fn sync(&self, repo: &Path, cache: &Path, id: &str, keep: &[String]) -> Result<PathBuf> {
        let root_dir = directory(repo)?;
        let source = if self.root.is_empty() {
            root_dir
        } else {
            directory_beneath(&root_dir, Path::new(&self.root))?
        };
        let directory = cache.join(id);
        ensure_directory(&directory)?;
        let hash = Sha256::digest(self.root.as_bytes());
        let workspace = directory.join(hex::encode(&hash[..4]));
        let sync = Sync { root: &self.disk_root, source: &source, keep };
        match metadata(&workspace)? {
            Some(meta) => {
                ensure!(meta.is_dir(), "預覽副本路徑不是資料夾");
                sync.directory(&workspace, Path::new(""))?;
            }
            None => {
                let stage = Builder::new().prefix("copy-").tempdir_in(&directory)?;
                Sync { keep: &[], ..sync }.directory(stage.path(), Path::new(""))?;
                fs::rename(stage.path(), &workspace)?;
            }
        }
        Ok(workspace)
    }
}

pub(super) fn project_root<'a>(repo: &Path, disk: &'a Path, marker: &str) -> Option<&'a Path> {
    disk.parent()?
        .ancestors()
        .take_while(|dir| dir.starts_with(repo))
        .find(|dir| {
            dir.join(marker).canonicalize().is_ok_and(|marker| {
                marker.strip_prefix(dir).is_ok_and(|rel| !skipped(rel)) && marker.is_file()
            })
        })
}

pub(crate) fn checked_file(repo: &Path, path: &str) -> Result<PathBuf> {
    let bad_file = || invalid(format!("請選擇專案內的一般檔案：{path}"));
    if skipped(Path::new(path)) {
        return Err(bad_file());
    }
    let disk = repo.join(path).canonicalize().map_err(|_| bad_file())?;
    let rel = disk.strip_prefix(repo).map_err(|_| bad_file())?;
    if skipped(rel) || !disk.is_file() {
        return Err(bad_file());
    }
    Ok(disk)
}

pub fn cache_directory(repo: &Path, cache: &Path) -> Result<PathBuf> {
    crate::thumbs::cache::ensure_outside(repo, cache)?;
    fs::create_dir_all(cache)?;
    let preview = cache.join("preview");
    ensure_directory(&preview)?;
    Ok(preview)
}

fn ensure_directory(path: &Path) -> Result<()> {
    match fs::create_dir(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == ErrorKind::AlreadyExists => {
            ensure!(fs::symlink_metadata(path)?.is_dir(), "預覽快取路徑不是資料夾");
            Ok(())
        }
        Err(e) => Err(e.into()),
    }
}

struct Sync<'a> {
    root: &'a Path,
    source: &'a File,
    keep: &'a [String],
}

impl Sync<'_> {
    fn source(&self, rel: &Path) -> io::Result<Option<Source>> {
        if skipped(rel) {
            return Ok(None);
        }
        let src = self.root.join(rel);
        let Some(meta) = metadata(&src)? else { return Ok(None) };
        if meta.is_dir() {
            return Ok(Some(Source::Directory));
        }
        if meta.is_file() {
            return Ok(Some(Source::File(meta)));
        }
        if meta.is_symlink()
            && let Ok(target) = src.canonicalize()
            && let Ok(target) = target.strip_prefix(self.root)
            && !skipped(target)
        {
            let mut relative = PathBuf::new();
            for _ in rel.parent().unwrap().components() {
                relative.push("..");
            }
            relative.push(target);
            if relative.as_os_str().is_empty() {
                relative.push(".");
            }
            return Ok(Some(Source::Link(relative)));
        }
        Ok(None)
    }

    fn directory(&self, dest: &Path, rel: &Path) -> Result<()> {
        for entry in fs::read_dir(self.root.join(rel))? {
            let name = entry?.file_name();
            let path = rel.join(&name);
            self.entry(&dest.join(&name), &path, self.source(&path)?)?;
        }
        for entry in fs::read_dir(dest)? {
            let entry = entry?;
            let path = rel.join(entry.file_name());
            if self.source(&path)?.is_none() {
                self.entry(&entry.path(), &path, None)?;
            }
        }
        Ok(())
    }

    fn entry(&self, dest: &Path, rel: &Path, source: Option<Source>) -> Result<()> {
        if self.keep.iter().any(|keep| rel.starts_with(keep)) {
            return Ok(());
        }
        let existing = metadata(dest)?;
        if existing.as_ref().is_some_and(Metadata::is_dir)
            && !matches!(source, Some(Source::Directory))
            && self.keep.iter().any(|keep| Path::new(keep).starts_with(rel))
        {
            self.prune(dest, rel)?;
            if fs::read_dir(dest)?.next().is_some() {
                return Ok(());
            }
        }
        match source {
            Some(Source::Directory) => {
                if !existing.as_ref().is_some_and(Metadata::is_dir) {
                    remove(dest, existing)?;
                    fs::create_dir(dest)?;
                }
                self.directory(dest, rel)?;
            }
            Some(Source::File(meta)) => {
                if let Some(current) = &existing
                    && current.is_file() && current.len() == meta.len()
                    && current.modified()? == meta.modified()?
                {
                    return Ok(());
                }
                if existing.as_ref().is_some_and(Metadata::is_dir) {
                    fs::remove_dir_all(dest)?;
                }
                let mut input = regular_beneath(self.source, rel)?;
                let meta = input.metadata()?;
                let mut temp = NamedTempFile::new_in(dest.parent().unwrap())?;
                io::copy(&mut input, temp.as_file_mut())?;
                temp.as_file().set_permissions(meta.permissions())?;
                temp.as_file().set_times(FileTimes::new().set_modified(meta.modified()?))?;
                temp.persist(dest)?;
            }
            Some(Source::Link(target)) => {
                if !existing.as_ref().is_some_and(Metadata::is_symlink) || fs::read_link(dest)? != target {
                    remove(dest, existing)?;
                    symlink(target, dest)?;
                }
            }
            None => remove(dest, existing)?,
        }
        Ok(())
    }

    fn prune(&self, dest: &Path, rel: &Path) -> Result<()> {
        for entry in fs::read_dir(dest)? {
            let entry = entry?;
            self.entry(&entry.path(), &rel.join(entry.file_name()), None)?;
        }
        Ok(())
    }
}

enum Source {
    Directory,
    File(Metadata),
    Link(PathBuf),
}

fn metadata(path: &Path) -> io::Result<Option<Metadata>> {
    match fs::symlink_metadata(path) {
        Ok(meta) => Ok(Some(meta)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

fn remove(path: &Path, meta: Option<Metadata>) -> io::Result<()> {
    match meta {
        Some(meta) if meta.is_dir() => fs::remove_dir_all(path),
        Some(_) => fs::remove_file(path),
        None => Ok(()),
    }
}
