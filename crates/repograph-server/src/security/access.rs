use rustix::fs::{Access, access};
use std::path::Path;
pub(crate) fn catalog_writable(path: &Path) -> bool {
    if path.exists() && (!path.is_file() || access(path, Access::WRITE_OK).is_err()) {
        return false;
    }
    let Some(mut p) = path.parent() else {
        return false;
    };
    while !p.exists() {
        let Some(next) = p.parent() else {
            return false;
        };
        p = next;
    }
    p.is_dir() && access(p, Access::WRITE_OK | Access::EXEC_OK).is_ok()
}
