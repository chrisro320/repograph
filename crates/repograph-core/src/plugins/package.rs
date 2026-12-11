use super::Manifest;
use crate::error::invalid;
use anyhow::Result;
use crate::platform_fs::{Dir, Mode, OFlags, apply_mode, name_path, open_dir, openat, permissions_mode};
use std::{ffi::OsStr, fs::{self, File}, io::{self, Read}, path::{Path, PathBuf}};

fn child(dir: &File, name: &OsStr) -> Result<File> {
    openat(dir, name, OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::NOCTTY, Mode::empty()).map(File::from)
        .map_err(|_| invalid("無法讀取外掛檔案。請確認資料夾不含連結，且每個檔案都能讀取。"))
}

pub(super) fn copy(source: &Path, dest: &Path) -> Result<Manifest> {
    package(source, Some(dest))
}

pub fn bundled_packages(project: &Path, directory: &Path) -> Vec<(PathBuf, Manifest)> {
    if !directory.is_absolute() { return Vec::new(); }
    let Ok(directory) = directory.canonicalize() else { return Vec::new() };
    if directory.starts_with(project) { return Vec::new(); }
    let Ok(entries) = directory.read_dir() else { return Vec::new() };
    let mut items: Vec<_> = entries.flatten().filter_map(|entry| {
        let path = entry.path();
        if !entry.file_type().ok()?.is_dir() || project.starts_with(&path) || path.to_str().is_none() { return None; }
        package(&path, None).ok().map(|manifest| (path, manifest))
    }).collect();
    items.sort_unstable_by(|(a, m), (b, n)| m.id.cmp(&n.id).then_with(|| a.cmp(b)));
    items.dedup_by(|a, b| a.1.id == b.1.id);
    items
}

pub fn bundled_packages_for(project: &Path) -> Vec<(PathBuf, Manifest)> {
    let base = std::env::var_os("REPOGRAPH_BUNDLED_EXTENSIONS").map(PathBuf::from).or_else(|| {
        let exe = std::env::current_exe().ok()?;
        Some(exe.parent()?.join("extensions"))
    });
    let root = project.canonicalize().unwrap_or_else(|_| project.to_owned());
    let bundles = base.map_or_else(Vec::new, |dir| bundled_packages(&root, &dir));
    #[cfg(not(target_os = "linux"))]
    let bundles = bundles.into_iter().filter(|(_, m)| matches!(m.id.as_str(), "decisions" | "pi-assistant" | "code-symbols")).collect();
    bundles
}

fn package(source: &Path, dest: Option<&Path>) -> Result<Manifest> {
    let dir = open_dir(source).map_err(|_| invalid("找不到外掛資料夾，請重新選擇。"))?;
    let mut text = String::new();
    let header = child(&dir, OsStr::new("plugin.toml")).map_err(|_| invalid("這個資料夾沒有可讀的 plugin.toml，請選擇外掛資料夾。"))?;
    if !header.metadata()?.is_file() { return Err(invalid("plugin.toml 必須是普通檔案。")); }
    header.take(65537).read_to_string(&mut text).map_err(|_| invalid("外掛說明不是可讀取的文字。"))?;
    if text.len() > 65536 { return Err(invalid("外掛說明太大，請向作者索取正確的版本。")); }
    let m = Manifest::parse(&text)?;
    fn visit(dir: &File, dest: Option<&Path>, depth: u32, count: &mut usize, remaining: &mut u64) -> Result<()> {
        for row in Dir::read_from(dir)? {
            let entry = row?;
            let bytes = entry.file_name().to_bytes();
            if matches!(bytes, b"." | b"..") || depth == 0 && bytes == b"plugin.toml" { continue; }
            *count += 1;
            if *count > 4096 || depth >= 64 { return Err(invalid("外掛包含太多檔案或資料夾。")); }
            let name = name_path(entry.file_name());
            let file = child(dir, name)?;
            let meta = file.metadata()?;
            let path = dest.map(|d| d.join(name));
            if meta.is_dir() {
                if let Some(path) = &path { fs::create_dir(path)?; }
                visit(&file, path.as_deref(), depth + 1, count, remaining)?;
            } else if meta.is_file() {
                if meta.len() > *remaining { return Err(invalid("外掛超過 128 MiB，請選擇外掛本身的資料夾。")); }
                let size = if let Some(path) = path {
                    let mut output = File::create_new(path)?;
                    let size = io::copy(&mut file.take(*remaining + 1), &mut output)?;
                    apply_mode(&output, 0o600 | (permissions_mode(&meta) & 0o100))?;
                    size
                } else { meta.len() };
                *remaining = remaining.checked_sub(size).ok_or_else(|| invalid("外掛超過 128 MiB。"))?;
            } else { return Err(invalid("外掛只能包含普通檔案與資料夾。")); }
        }
        Ok(())
    }
    let mut remaining = 128 * 1024 * 1024 - text.len() as u64;
    if let Some(dest) = dest { fs::write(dest.join("plugin.toml"), text)?; }
    visit(&dir, dest, 0, &mut 1, &mut remaining)?;
    if let Some(p) = &m.program && !fs::symlink_metadata(dest.unwrap_or(source).join(p)).is_ok_and(|f| f.is_file() && (cfg!(windows) || permissions_mode(&f) & 0o100 != 0)) { return Err(invalid("找不到可執行的外掛程式，請確認檔案存在且已允許執行。")); }
    Ok(m)
}
