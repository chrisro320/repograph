use super::super::{disk::{self, Dir}, plan::{fingerprint, fingerprint_to}};
use crate::error::{conflict, invalid};
use anyhow::{Context, Result};
use rustix::fs::{Mode, OFlags, openat};
use std::{fs::{File, Permissions, TryLockError}, io, os::unix::fs::{MetadataExt, PermissionsExt}, path::{Component, Path}, thread, time::{Duration, Instant}};

const LOCK_WAIT: Duration = Duration::from_secs(2);

pub(super) fn safe_path(path: &str) -> Result<()> {
    if path.chars().any(char::is_control) || disk::original(path).is_err() {
        return Err(invalid(format!("「{path}」不是安全的相對路徑，請重新選取檔案。")));
    }
    Ok(())
}

pub(super) fn directory(path: &Path) -> Result<Dir> {
    let mut dir = Dir::at(if path.is_absolute() { Path::new("/") } else { Path::new(".") })?;
    for part in path.components() {
        match part {
            Component::RootDir | Component::CurDir => (),
            Component::Normal(name) => {
                let name = name.to_str().ok_or_else(|| invalid("請選擇有效的目錄路徑。"))?;
                dir = dir.child(name, false).context("無法開啟目錄，請確認路徑沒有符號連結。")?;
            }
            _ => return Err(invalid("目錄路徑不得回到上層。")),
        }
    }
    Ok(dir)
}

pub(super) fn stage_directory(root: &Dir, path: &Path) -> Result<Dir> {
    let stage = directory(path)?;
    let root_path = std::fs::read_link(root.proc_path())?;
    let stage_path = std::fs::read_link(stage.proc_path())?;
    if root_path.starts_with(&stage_path) || stage_path.starts_with(&root_path) {
        return Err(invalid("請使用與專案目錄分開的外掛暫存目錄。"));
    }
    Ok(stage)
}

pub(in crate::cleanup) fn lock(root: &Dir) -> Result<(File, Dir)> {
    let meta = root.child(".repograph", true)?;
    let fd = openat(&meta.0, "tx.lock", OFlags::RDWR | OFlags::CREATE | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC, Mode::from_raw_mode(0o600)).map_err(io::Error::from).context("無法開啟交易鎖，請確認權限與路徑。")?;
    let file = File::from(fd);
    let stat = file.metadata()?;
    if !stat.is_file() || stat.nlink() != 1 {
        return Err(invalid("交易鎖不是獨立的一般檔案，請檢查專案的交易目錄。"));
    }
    let deadline = Instant::now() + LOCK_WAIT;
    loop {
        match file.try_lock() {
            Ok(()) => break,
            Err(TryLockError::WouldBlock) if Instant::now() < deadline => thread::sleep(Duration::from_millis(20)),
            Err(TryLockError::WouldBlock) => return Err(conflict("另一個交易正在寫入，請稍後再試。")),
            Err(TryLockError::Error(e)) => return Err(anyhow::Error::from(e).context("無法取得交易鎖。")),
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
    optional(root.end(path, false).and_then(|e| e.open())).with_context(|| format!("無法安全開啟「{path}」，請確認這是一般檔案且不含符號連結。"))
}

pub(super) fn target_file(root: &Dir, path: &str, settings: &crate::config::Settings) -> Result<Option<File>> {
    safe_path(path)?;
    if settings.is_metadata(path) || settings.config.scan.excluded(path) {
        return Err(invalid(format!("「{path}」是專案的保留或排除路徑，不能交易。")));
    }
    open(root, path)
}

pub(super) fn staged_file(stage: &Dir, name: &str) -> Result<File> {
    safe_path(name)?;
    let f = open(stage, name)?.ok_or_else(|| invalid(format!("找不到暫存檔案「{name}」，請重新產生操作。")))?;
    if f.metadata()?.nlink() != 1 { return Err(invalid("暫存檔案不得連結到其他檔案，請重新產生。")); }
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
    conflict(format!("「{path}」已變更，為保留目前的檔案，請重新確認整批操作。"))
}

pub(super) fn install(root: &Dir, r: &super::wal::Record, temp: &str, src: &File, reverse: bool, buf: &mut [u8]) -> Result<()> {
    let path = &r.target_path;
    let (from, to) = if reverse { (&r.to_sha, &r.from_sha) } else { (&r.from_sha, &r.to_sha) };
    let entry = root.end(path, true)?;
    entry.dir.atomic_with(&entry.name, temp, from.is_some(), |out| {
        if Some(image(src, out, buf)?) != *to { return Err(changed(path)); }
        #[cfg(test)] super::tests::checkpoint("copying");
        if current(root, path, buf)? != *from { return Err(changed(path)); }
        out.set_permissions(Permissions::from_mode(r.mode & 0o777))?;
        Ok(())
    })?;
    entry.dir.0.sync_all()?;
    Ok(())
}

pub(super) fn remove(root: &Dir, path: &str, temp: &str) -> Result<()> {
    let entry = root.end(path, false)?;
    entry.rename_to(&entry.dir.end(temp, false)?)?;
    #[cfg(test)] super::tests::checkpoint("detached");
    entry.dir.unlink(temp)?;
    entry.dir.0.sync_all()?;
    Ok(())
}
