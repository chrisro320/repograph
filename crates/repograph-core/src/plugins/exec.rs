use super::manifest::valid_program_name;
use crate::error::{invalid, missing};
use anyhow::Result;
use rustix::fs::{Access, AtFlags, CWD, accessat};
use std::{env, ffi::OsStr, path::{Path, PathBuf}};

pub(super) fn executable_outside(root: &Path, path: &Path) -> Option<PathBuf> {
    if !path.is_absolute() || path.starts_with(root) { return None; }
    let resolved = path.canonicalize().ok()?;
    if resolved.starts_with(root) || !resolved.metadata().ok()?.is_file() { return None; }
    accessat(CWD, &resolved, Access::EXEC_OK, AtFlags::EACCESS).ok()?;
    Some(resolved)
}

pub(super) fn resolve(root: &Path, target: &str, override_path: Option<&Path>, path: Option<&OsStr>) -> Result<PathBuf> {
    locate(root, target, override_path, path)?.ok_or_else(|| missing(format!("在專案外找不到可執行的程式 {target}；請安裝它並加入 PATH，或在外掛設定指定覆寫路徑。")))
}

pub(super) fn locate(root: &Path, target: &str, override_path: Option<&Path>, path: Option<&OsStr>) -> Result<Option<PathBuf>> {
    if !valid_program_name(target) { return Err(invalid("執行權限只接受程式名稱，不可加上路徑或參數。")); }
    if let Some(override_path) = override_path {
        return executable_outside(root, override_path).map(Some).ok_or_else(|| invalid(format!(
            "無法使用外掛設定為 {target} 指定的程式；請改選專案外的可執行檔，或清除覆寫路徑。"
        )));
    }
    for entry in path.into_iter().flat_map(env::split_paths) {
        if !entry.is_absolute() || entry.starts_with(root) { continue; }
        let Ok(dir) = entry.canonicalize() else { continue };
        if dir.starts_with(root) { continue; }
        if let Some(executable) = executable_outside(root, &dir.join(target)) { return Ok(Some(executable)); }
    }
    Ok(None)
}
