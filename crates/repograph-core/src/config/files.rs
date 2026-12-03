use anyhow::{Context, Result, ensure};
use rustix::fs::{CWD, Dir, Mode, OFlags, ResolveFlags, openat2};
use std::{
    fs::{self, File},
    io::ErrorKind,
    path::{Path, PathBuf},
};

struct Root {
    path: PathBuf,
    dir: File,
}
impl Root {
    fn open(path: &Path) -> Result<Self> {
        let path = path.canonicalize()?;
        let fd = openat2(
            CWD,
            &path,
            OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC,
            Mode::empty(),
            ResolveFlags::NO_SYMLINKS,
        )?;
        Ok(Self {
            path,
            dir: fd.into(),
        })
    }
}

/// The project may reference either root, but cannot grant itself another one via a symlink.
/// Pin both directories and open canonical paths beneath their descriptors, including for listing.
pub(super) struct Files {
    repo: Root,
    external: Option<Root>,
}
impl Files {
    pub fn new(repo: &Path, external: Option<&Path>) -> Result<Self> {
        let repo = Root::open(repo)?;
        let external = external.map(std::path::absolute).transpose()?;
        let external = external
            .as_deref()
            .and_then(Path::parent)
            .map(Root::open)
            .transpose()?;
        Ok(Self { repo, external })
    }
    pub fn config_dir(&self) -> &Path {
        &self.external.as_ref().unwrap_or(&self.repo).path
    }
    pub fn pack_dirs(&self) -> [PathBuf; 2] {
        [
            self.config_dir().join("packs"),
            self.repo.path.join(".repograph/packs"),
        ]
    }
    fn open(&self, path: &Path, flags: OFlags) -> Result<Option<File>> {
        let mut existing = path;
        let canonical = loop {
            match existing.canonicalize() {
                Ok(p) => break p,
                Err(e) if e.kind() == ErrorKind::NotFound => {
                    ensure!(
                        !fs::symlink_metadata(existing).is_ok_and(|m| m.is_symlink()),
                        "dangling symlink: {}",
                        existing.display()
                    );
                    existing = existing.parent().context("no existing ancestor")?;
                }
                Err(e) => return Err(e.into()),
            }
        };
        let (root, rel) = self
            .external
            .iter()
            .chain([&self.repo])
            .find_map(|r| canonical.strip_prefix(&r.path).ok().map(|rel| (r, rel)))
            .with_context(|| format!("{} is outside the allowed roots", path.display()))?;
        if existing != path {
            return Ok(None);
        }
        let fd = openat2(
            &root.dir,
            if rel.as_os_str().is_empty() {
                Path::new(".")
            } else {
                rel
            },
            flags | OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NONBLOCK,
            Mode::empty(),
            ResolveFlags::BENEATH | ResolveFlags::NO_SYMLINKS,
        )
        .map_err(std::io::Error::from)?;
        Ok(Some(File::from(fd)))
    }
    pub fn file(&self, path: &Path) -> Result<Option<File>> {
        let Some(file) = self.open(path, OFlags::empty())? else {
            return Ok(None);
        };
        ensure!(
            file.metadata()?.is_file(),
            "{} is not a regular file",
            path.display()
        );
        Ok(Some(file))
    }
    pub fn directory(&self, path: &Path) -> Result<Option<Dir>> {
        Ok(self
            .open(path, OFlags::DIRECTORY)?
            .map(Dir::new)
            .transpose()?)
    }
}
