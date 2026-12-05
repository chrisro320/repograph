use super::files::{directory, directory_beneath, regular_beneath};
use anyhow::{Result, ensure};
use rustix::fs::{FlockOperation, Mode, OFlags, flock, mkdirat, openat};
use sha2::{Digest, Sha256};
use std::{
    ffi::OsStr,
    fs::{self, File, Metadata},
    io::{self, Read, Write},
    os::{fd::AsRawFd, unix::fs::MetadataExt},
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;

pub(super) fn file_path(dir: &File) -> PathBuf {
    format!("/proc/self/fd/{}", dir.as_raw_fd()).into()
}

pub(super) fn swap_directory(repo: &File, create: bool) -> io::Result<File> {
    let metadata = child_directory(repo, ".repograph", create)?;
    child_directory(&metadata, "swaps", create)
}

fn child_directory(parent: &File, name: &str, create: bool) -> io::Result<File> {
    if create {
        match mkdirat(parent, name, Mode::from_raw_mode(0o700)) {
            Ok(()) => parent.sync_all()?,
            Err(rustix::io::Errno::EXIST) => (),
            Err(e) => return Err(e.into()),
        }
    }
    directory_beneath(parent, Path::new(name))
}

pub(super) fn stage(dir: &File, input: impl Read) -> io::Result<NamedTempFile> {
    let mut input = input;
    let mut temp = NamedTempFile::new_in(file_path(dir))?;
    io::copy(&mut input, temp.as_file_mut())?;
    Ok(temp)
}

pub(super) fn persist(dir: &File, name: &OsStr, temp: NamedTempFile) -> io::Result<()> {
    temp.as_file().sync_all()?;
    temp.persist(file_path(dir).join(name))?;
    dir.sync_all()
}

pub(super) fn write(dir: &File, name: &str, input: impl Read) -> io::Result<()> {
    persist(dir, name.as_ref(), stage(dir, input)?)
}

pub(super) fn digest(input: &mut impl Read) -> io::Result<String> {
    let mut hash = Sha256::new();
    io::copy(input, &mut hash)?;
    Ok(hex::encode(hash.finalize()))
}

pub(super) struct TargetFile<'a> {
    pub dir: File,
    pub name: &'a OsStr,
}

impl<'a> TargetFile<'a> {
    pub fn at(repo: &File, path: &'a Path) -> io::Result<Self> {
        let parent = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
        let dir = if parent.as_os_str().is_empty() { repo.try_clone()? } else { directory_beneath(repo, parent)? };
        Ok(Self { dir, name: path.file_name().ok_or(io::ErrorKind::InvalidInput)? })
    }

    pub fn open(&self) -> io::Result<File> {
        regular_beneath(&self.dir, self.name.as_ref())
    }

    pub fn changed(&self, was: &Metadata, sha: &str) -> io::Result<bool> {
        let mut current = self.open()?;
        let m = current.metadata()?;
        let stamp = |m: &Metadata| (m.dev(), m.ino(), m.len(), m.mtime(), m.mtime_nsec(), m.ctime(), m.ctime_nsec());
        Ok(stamp(was) != stamp(&m) && digest(&mut current)? != sha)
    }

    pub fn stage(&self, input: impl Read, permissions: fs::Permissions) -> io::Result<NamedTempFile> {
        let temp = stage(&self.dir, input)?;
        temp.as_file().set_permissions(permissions)?;
        temp.as_file().sync_all()?;
        Ok(temp)
    }

    pub fn replace(&self, temp: NamedTempFile) -> io::Result<()> {
        temp.persist(file_path(&self.dir).join(self.name))?;
        Ok(())
    }
}

pub(super) struct SwapLog {
    file: File,
    dir: File,
}

impl SwapLog {
    pub fn open(catalog: &Path) -> Result<Self> {
        let parent = catalog.parent().unwrap();
        let name = "swap-log.jsonl";
        ensure!(catalog.file_name() != Some(name.as_ref()), "清冊路徑與套用紀錄衝突");
        fs::create_dir_all(parent)?;
        let dir = directory(&parent.canonicalize()?)?;
        let file = File::from(openat(
            &dir, name,
            OFlags::APPEND | OFlags::CREATE | OFlags::WRONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC,
            Mode::from_raw_mode(0o600),
        )?);
        let meta = file.metadata()?;
        ensure!(meta.is_file() && meta.nlink() == 1, "套用紀錄路徑不是獨立的一般檔案");
        Ok(Self { file, dir })
    }

    pub fn append(&mut self, entry: &impl serde::Serialize) -> Result<()> {
        let mut line = serde_json::to_vec(entry)?;
        line.push(b'\n');
        flock(&self.file, FlockOperation::LockExclusive)?;
        let len = self.file.metadata()?.len();
        if let Err(e) = self.file.write_all(&line).and_then(|()| self.file.sync_all()) {
            self.file.set_len(len)?;
            return Err(e.into());
        }
        self.dir.sync_all()?;
        Ok(())
    }
}
