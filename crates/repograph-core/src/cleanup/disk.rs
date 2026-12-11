use crate::{
    access::checked,
    config::Settings,
    error::DomainError,
    paths::{below, collision_key, normalize},
    platform_fs::{self, Errno},
};
use anyhow::{Context, Result, ensure};
use crate::platform_fs::{
    AtFlags, Mode, OFlags, RenameFlags, mkdirat, openat, renameat, renameat_with, statat, unlinkat,
};
use std::{
    fs::{self, File},
    io::{self, Write},
    path::Path,
};
fn bad(s: &str) -> anyhow::Error {
    DomainError::BadPath(s.into()).into()
}
pub(super) fn original(p: &str) -> Result<()> {
    if p.is_empty()
        || normalize(p)?.as_ref() != p
        || collision_key(p).split('/').any(|c| c == ".git")
        || below(&collision_key(p), ".repograph")
    {
        return Err(bad(p));
    }
    Ok(())
}
pub(super) fn ordinary(root: &Path, settings: &Settings, p: &str) -> Result<()> {
    original(p)?;
    #[cfg(not(target_os = "linux"))]
    let canonical = root.canonicalize()?;
    #[cfg(not(target_os = "linux"))]
    let root = canonical.as_path();
    if settings.is_metadata(p) || checked(root, &settings.config.scan, p)? != root.join(p) {
        return Err(bad(p));
    }
    Ok(())
}
fn component(p: &str) -> Result<()> {
    if p.is_empty() || matches!(p, "." | "..") || normalize(p).is_err() || p.contains('/') {
        return Err(bad(p));
    }
    Ok(())
}
fn errno(e: Errno, p: &str) -> anyhow::Error {
    if matches!(e, Errno::LOOP | Errno::NOTDIR) {
        bad(p)
    } else {
        io::Error::from(e).into()
    }
}
pub(super) fn missing(e: &anyhow::Error) -> bool {
    crate::error::vanished(e)
}
pub(super) struct Dir(pub(super) File);
impl Dir {
    pub(super) fn at(root: &Path) -> Result<Self> {
        Ok(Self(platform_fs::open_dir(root)?))
    }
    pub(super) fn child(&self, name: &str, create: bool) -> Result<Self> {
        component(name)?;
        let flags = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
        let open = || openat(&self.0, name, flags, Mode::empty());
        let fd = match open() {
            Err(Errno::NOENT) if create => {
                match mkdirat(&self.0, name, Mode::from_raw_mode(0o755)) {
                    Ok(()) => self.sync()?,
                    Err(Errno::EXIST) => (),
                    Err(e) => return Err(errno(e, name)),
                }
                open()
            }
            r => r,
        };
        Ok(Self(fd.map_err(|e| errno(e, name))?.into()))
    }

    pub(super) fn create_new(&self, name: &str) -> Result<Self> {
        component(name)?;
        mkdirat(&self.0, name, Mode::from_raw_mode(0o700)).map_err(|e| errno(e, name))?;
        self.child(name, false)
    }
    pub(super) fn end(&self, p: &str, create: bool) -> Result<Entry> {
        let mut d = Self(self.0.try_clone()?);
        let mut parts = p.split('/').peekable();
        while let Some(s) = parts.next() {
            component(s)?;
            if parts.peek().is_none() {
                return Ok(Entry {
                    dir: d,
                    name: s.into(),
                });
            }
            d = d.child(s, create)?;
        }
        Err(bad(p))
    }
    pub(super) fn proc_path(&self) -> Result<std::path::PathBuf> {
        Ok(platform_fs::directory_path(&self.0)?)
    }
    pub(super) fn sync(&self) -> io::Result<()> {
        platform_fs::sync_dir(&self.0)
    }
    pub(super) fn atomic(&self, name: &str, bytes: &[u8]) -> Result<()> {
        component(name)?;
        let temp = format!(".tmp-{}", uuid::Uuid::new_v4().simple());
        self.atomic_with(name, &temp, true, |f| {
            f.write_all(bytes)?;
            Ok(())
        })
    }
    pub(super) fn atomic_with<T>(&self, name: &str, temp: &str, replace: bool, write: impl FnOnce(&mut File) -> Result<T>) -> Result<T> {
        component(name)?;
        component(temp)?;
        let mut f = File::from(
            openat(
                &self.0,
                temp,
                OFlags::CREATE | OFlags::EXCL | OFlags::WRONLY | OFlags::CLOEXEC,
                Mode::from_raw_mode(0o600),
            )
            .map_err(io::Error::from)?,
        );
        let publish = || -> Result<T> {
            let result = write(&mut f)?;
            f.sync_all()?;
            drop(f);
            if replace {
                renameat(&self.0, temp, &self.0, name)
            } else {
                renameat_with(&self.0, temp, &self.0, name, RenameFlags::NOREPLACE)
            }.map_err(io::Error::from)?;
            Ok(result)
        };
        let result = publish();
        if result.is_err() {
            let _ = unlinkat(&self.0, temp, AtFlags::empty());
        }
        result
    }
    pub(super) fn unlink(&self, name: &str) -> Result<()> {
        component(name)?;
        unlinkat(&self.0, name, AtFlags::empty()).map_err(io::Error::from)?;
        Ok(())
    }
    pub(super) fn remove_batch(&self, id: &str) -> Result<()> {
        component(id)?;
        fs::remove_dir_all(self.proc_path()?.join(id))?;
        Ok(())
    }
}
pub(super) struct Entry {
    pub(super) dir: Dir,
    pub(super) name: String,
}
impl Entry {
    pub(super) fn open(&self) -> Result<File> {
        let f = File::from(
            openat(
                &self.dir.0,
                &self.name,
                OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC,
                Mode::empty(),
            )
            .map_err(|e| errno(e, &self.name))?,
        );
        ensure!(f.metadata()?.is_file(), "not a regular file: {}", self.name);
        Ok(f)
    }
    pub(super) fn exists(&self) -> Result<bool> {
        match statat(&self.dir.0, &self.name, AtFlags::SYMLINK_NOFOLLOW) {
            Ok(_) => Ok(true),
            Err(Errno::NOENT) => Ok(false),
            Err(e) => Err(errno(e, &self.name)),
        }
    }
    pub(super) fn rename_to(&self, dst: &Self) -> Result<()> {
        renameat_with(
            &self.dir.0,
            &self.name,
            &dst.dir.0,
            &dst.name,
            RenameFlags::NOREPLACE,
        )
        .map_err(io::Error::from)
        .with_context(|| {
            format!(
                "move {} to {} without replacing existing data",
                self.name, dst.name
            )
        })
    }
}
