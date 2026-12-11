use anyhow::{Context, Result, ensure};
use crate::platform_fs::{Dir, OFlags, open_beneath, open_root};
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
        let dir = open_root(&path)?;
        Ok(Self { path, dir })
    }
}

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
        Ok(Some(open_beneath(&root.dir, rel, flags)?))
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
        if crate::scan::private_file(&file)? {
            return Err(crate::error::invalid(crate::tr!("config.files.private_key")));
        }
        Ok(Some(file))
    }
    pub fn directory(&self, path: &Path) -> Result<Option<Dir>> {
        Ok(self
            .open(path, OFlags::DIRECTORY)?
            .map(Dir::new)
            .transpose()?)
    }
}
