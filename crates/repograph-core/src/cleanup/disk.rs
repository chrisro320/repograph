//! Descriptor-relative, no-follow operations. A path validated during planning is not a write capability.
use crate::{
    access::checked,
    config::Settings,
    error::DomainError,
    paths::{below, normalize},
};
use anyhow::{Context, Result, ensure};
use rustix::fs::{
    AtFlags, Mode, OFlags, RenameFlags, mkdirat, openat, renameat, renameat_with, statat, unlinkat,
};
use std::{
    fs::{self, File},
    io::{self, Write},
    os::fd::AsRawFd,
    path::{Path, PathBuf},
};
fn bad(s: &str) -> anyhow::Error {
    DomainError::BadPath(s.into()).into()
}
pub(super) fn original(p: &str) -> Result<()> {
    if p.is_empty()
        || normalize(p)?.as_ref() != p
        || p.split('/').any(|c| c == ".git")
        || below(p, ".repograph")
    {
        return Err(bad(p));
    }
    Ok(())
}
pub(super) fn ordinary(root: &Path, settings: &Settings, p: &str) -> Result<()> {
    original(p)?;
    if settings.is_metadata(p) || checked(root, &settings.config.scan, p)? != root.join(p) {
        return Err(bad(p));
    }
    Ok(())
}
fn component(p: &str) -> Result<()> {
    if p.is_empty() || matches!(p, "." | "..") || p.contains(['/', '\\', '\0']) {
        return Err(bad(p));
    }
    Ok(())
}
fn errno(e: rustix::io::Errno, p: &str) -> anyhow::Error {
    if matches!(e, rustix::io::Errno::LOOP | rustix::io::Errno::NOTDIR) {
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
        Ok(Self(File::open(root)?))
    }
    pub(super) fn child(&self, name: &str, create: bool) -> Result<Self> {
        component(name)?;
        let flags = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
        let open = || openat(&self.0, name, flags, Mode::empty());
        let fd = match open() {
            Err(rustix::io::Errno::NOENT) if create => {
                match mkdirat(&self.0, name, Mode::from_raw_mode(0o755)) {
                    Ok(()) | Err(rustix::io::Errno::EXIST) => (),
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
    pub(super) fn proc_path(&self) -> PathBuf {
        PathBuf::from(format!("/proc/self/fd/{}", self.0.as_raw_fd()))
    }
    pub(super) fn atomic(&self, name: &str, bytes: &[u8]) -> Result<()> {
        component(name)?;
        let temp = format!(".tmp-{}", uuid::Uuid::new_v4().simple());
        let mut f = File::from(
            openat(
                &self.0,
                &temp,
                OFlags::CREATE | OFlags::EXCL | OFlags::WRONLY | OFlags::CLOEXEC,
                Mode::from_raw_mode(0o600),
            )
            .map_err(io::Error::from)?,
        );
        let mut write = || -> Result<()> {
            f.write_all(bytes)?;
            f.sync_all()?;
            renameat(&self.0, &temp, &self.0, name).map_err(io::Error::from)?;
            Ok(())
        };
        if let Err(e) = write() {
            let _ = unlinkat(&self.0, &temp, AtFlags::empty());
            return Err(e);
        }
        Ok(())
    }
    pub(super) fn unlink(&self, name: &str) -> Result<()> {
        component(name)?;
        unlinkat(&self.0, name, AtFlags::empty()).map_err(io::Error::from)?;
        Ok(())
    }
    pub(super) fn remove_batch(&self, id: &str) -> Result<()> {
        component(id)?;
        fs::remove_dir_all(self.proc_path().join(id))?;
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
            Err(rustix::io::Errno::NOENT) => Ok(false),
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
