use super::super::{disk::{self, Dir}, plan::{fingerprint, fingerprint_to}};
use crate::error::{conflict, invalid};
use anyhow::{Context, Result};
use crate::platform_fs::{Mode, OFlags, apply_mode, open_root, openat, real_directory_path, single_link};
use std::{fs::{File, TryLockError}, io, path::{Component, Path}, thread, time::{Duration, Instant}};

const LOCK_WAIT: Duration = Duration::from_secs(2);

pub(super) fn safe_path(path: &str) -> Result<()> {
    if path.chars().any(char::is_control) || disk::original(path).is_err() {
        return Err(invalid(crate::tr!("cleanup.unsafe_relative", path = path)));
    }
    Ok(())
}

pub(super) fn directory(path: &Path) -> Result<Dir> {
    if path.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err(invalid(crate::tr!("cleanup.parent_path")));
    }
    Ok(Dir(open_root(path).context(crate::tr!("cleanup.open_directory"))?))
}

pub(super) fn stage_directory(root: &Dir, path: &Path) -> Result<Dir> {
    let stage = directory(path)?;
    let root_path = real_directory_path(&root.0)?;
    let stage_path = real_directory_path(&stage.0)?;
    if root_path.starts_with(&stage_path) || stage_path.starts_with(&root_path) {
        return Err(invalid(crate::tr!("cleanup.stage_separate")));
    }
    Ok(stage)
}

pub(in crate::cleanup) fn lock(root: &Dir) -> Result<(File, Dir)> {
    let meta = root.child(".repograph", true)?;
    let fd = openat(&meta.0, "tx.lock", OFlags::RDWR | OFlags::CREATE | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC, Mode::from_raw_mode(0o600)).map_err(io::Error::from).context(crate::tr!("cleanup.lock_open"))?;
    let file = File::from(fd);
    let stat = file.metadata()?;
    if !stat.is_file() || !single_link(&file)? {
        return Err(invalid(crate::tr!("cleanup.lock_file")));
    }
    let deadline = Instant::now() + LOCK_WAIT;
    loop {
        match file.try_lock() {
            Ok(()) => break,
            Err(TryLockError::WouldBlock) if Instant::now() < deadline => thread::sleep(Duration::from_millis(20)),
            Err(TryLockError::WouldBlock) => return Err(conflict(crate::tr!("cleanup.lock_busy"))),
            Err(TryLockError::Error(e)) => return Err(anyhow::Error::from(e).context(crate::tr!("cleanup.lock_acquire"))),
        }
    }
    Ok((file, meta))
}

pub(super) fn optional<T>(result: Result<T>) -> Result<Option<T>> {
    match result {
        Err(e) if e.downcast_ref::<io::Error>().is_some_and(|e| e.kind() == io::ErrorKind::NotFound) => Ok(None),
        r => r.map(Some),
    }
}

pub(super) fn open(root: &Dir, path: &str) -> Result<Option<File>> {
    optional(root.end(path, false).and_then(|e| e.open())).with_context(|| crate::tr!("cleanup.safe_open", path = path))
}

pub(super) fn target_file(root: &Dir, path: &str, settings: &crate::config::Settings) -> Result<Option<File>> {
    safe_path(path)?;
    if settings.is_metadata(path) || settings.config.scan.excluded(path) {
        return Err(invalid(crate::tr!("cleanup.reserved_path", path = path)));
    }
    #[cfg(not(target_os = "linux"))]
    {
        let dir = real_directory_path(&root.0)?;
        let resolved = crate::access::checked(&dir, &settings.config.scan, path)?;
        let key = resolved.strip_prefix(&dir).ok().and_then(crate::paths::repo_key);
        if key.as_deref() != Some(path) || key.as_deref().is_some_and(|key| settings.is_metadata(key)) {
            return Err(invalid(crate::tr!("cleanup.nonphysical_path", path = path)));
        }
    }
    open(root, path)
}

pub(super) fn staged_file(stage: &Dir, name: &str) -> Result<File> {
    safe_path(name)?;
    let f = open(stage, name)?.ok_or_else(|| invalid(crate::tr!("cleanup.staged_file_missing", name = name)))?;
    if !single_link(&f)? { return Err(invalid(crate::tr!("cleanup.stage_link"))); }
    Ok(f)
}

pub(super) fn digest(file: &File, buf: &mut [u8]) -> Result<String> {
    Ok(hex::encode(fingerprint(file, buf)?.0))
}

pub(super) fn current(root: &Dir, path: &str, buf: &mut [u8]) -> Result<Option<String>> {
    open(root, path)?.map(|f| digest(&f, buf)).transpose()
}

pub(super) fn image(src: &File, dst: &mut File, buf: &mut [u8]) -> Result<String> {
    Ok(hex::encode(fingerprint_to(src, buf, dst)?.0))
}

pub(super) fn changed(path: &str) -> anyhow::Error {
    conflict(crate::tr!("cleanup.file_changed", path = path))
}

pub(super) fn install(root: &Dir, r: &super::wal::Record, temp: &str, src: &File, reverse: bool, buf: &mut [u8]) -> Result<()> {
    let path = &r.target_path;
    let (from, to) = if reverse { (&r.to_sha, &r.from_sha) } else { (&r.from_sha, &r.to_sha) };
    let entry = root.end(path, true)?;
    entry.dir.atomic_with(&entry.name, temp, from.is_some(), |out| {
        if Some(image(src, out, buf)?) != *to { return Err(changed(path)); }
        #[cfg(test)] super::tests::checkpoint("copying");
        if current(root, path, buf)? != *from { return Err(changed(path)); }
        apply_mode(out, r.mode & 0o777)?;
        Ok(())
    })?;
    entry.dir.sync()?;
    Ok(())
}

pub(super) fn remove(root: &Dir, path: &str, temp: &str) -> Result<()> {
    let entry = root.end(path, false)?;
    entry.rename_to(&entry.dir.end(temp, false)?)?;
    #[cfg(test)] super::tests::checkpoint("detached");
    entry.dir.unlink(temp)?;
    entry.dir.sync()?;
    Ok(())
}
