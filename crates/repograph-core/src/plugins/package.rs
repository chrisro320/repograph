use super::Manifest;
use crate::error::invalid;
use anyhow::Result;
use rustix::fs::{Dir, Mode, OFlags, openat};
use std::{ffi::OsStr, fs::{self, File}, io::{self, Read}, os::unix::{ffi::OsStrExt, fs::PermissionsExt}, path::Path};

fn child(dir: &File, name: &OsStr) -> Result<File> {
    openat(dir, name, OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::NOCTTY, Mode::empty()).map(File::from)
        .map_err(|_| invalid("無法讀取外掛檔案。請確認資料夾不含連結，且每個檔案都能讀取。"))
}

pub(super) fn copy(source: &Path, dest: &Path) -> Result<Manifest> {
    let dir = File::open(source).map_err(|_| invalid("找不到外掛資料夾，請重新選擇。"))?;
    let mut text = String::new();
    let header = child(&dir, OsStr::new("plugin.toml")).map_err(|_| invalid("這個資料夾沒有可讀的 plugin.toml，請選擇外掛資料夾。"))?;
    if !header.metadata()?.is_file() { return Err(invalid("plugin.toml 必須是普通檔案。")); }
    header.take(65537).read_to_string(&mut text).map_err(|_| invalid("外掛說明不是可讀取的文字。"))?;
    if text.len() > 65536 { return Err(invalid("外掛說明太大，請向作者索取正確的版本。")); }
    let m = Manifest::parse(&text)?;
    fn visit(dir: &File, dest: &Path, depth: u32, count: &mut usize, remaining: &mut u64) -> Result<()> {
        for row in Dir::read_from(dir)? {
            let entry = row?;
            let bytes = entry.file_name().to_bytes();
            if matches!(bytes, b"." | b"..") || depth == 0 && bytes == b"plugin.toml" { continue; }
            *count += 1;
            if *count > 4096 || depth >= 64 { return Err(invalid("外掛包含太多檔案或資料夾。")); }
            let name = OsStr::from_bytes(bytes);
            let file = child(dir, name)?;
            let meta = file.metadata()?;
            let path = dest.join(name);
            if meta.is_dir() {
                fs::create_dir(&path)?;
                visit(&file, &path, depth + 1, count, remaining)?;
            } else if meta.is_file() {
                if meta.len() > *remaining { return Err(invalid("外掛超過 128 MiB，請選擇外掛本身的資料夾。")); }
                let mut output = File::create_new(&path)?;
                let size = io::copy(&mut file.take(*remaining + 1), &mut output)?;
                *remaining = remaining.checked_sub(size).ok_or_else(|| invalid("外掛超過 128 MiB。"))?;
                output.set_permissions(fs::Permissions::from_mode(0o600 | (meta.permissions().mode() & 0o100)))?;
            } else { return Err(invalid("外掛只能包含普通檔案與資料夾。")); }
        }
        Ok(())
    }
    let mut remaining = 128 * 1024 * 1024 - text.len() as u64;
    fs::write(dest.join("plugin.toml"), text)?;
    visit(&dir, dest, 0, &mut 1, &mut remaining)?;
    if let Some(p) = &m.program && !fs::metadata(dest.join(p)).is_ok_and(|f| f.is_file() && f.permissions().mode() & 0o100 != 0) { return Err(invalid("找不到可執行的外掛程式，請確認檔案存在且已允許執行。")); }
    Ok(m)
}
