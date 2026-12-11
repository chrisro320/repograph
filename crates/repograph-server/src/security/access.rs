#[cfg(unix)]
use rustix::fs::{Access, access};
use std::path::Path;
#[cfg(unix)]
fn writable(path: &Path, directory: bool) -> bool {
    let mode = if directory { Access::WRITE_OK | Access::EXEC_OK } else { Access::WRITE_OK };
    access(path, mode).is_ok()
}

#[cfg(windows)]
fn writable(path: &Path, directory: bool) -> bool {
    if directory {
        use std::os::windows::fs::OpenOptionsExt;
        const ADD_FILE: u32 = 0x0002;
        const ADD_SUBDIRECTORY: u32 = 0x0004;
        const BACKUP_SEMANTICS: u32 = 0x0200_0000;
        std::fs::OpenOptions::new().access_mode(ADD_FILE | ADD_SUBDIRECTORY).custom_flags(BACKUP_SEMANTICS).open(path).is_ok()
    } else {
        std::fs::OpenOptions::new().write(true).open(path).is_ok()
    }
}

pub(crate) fn catalog_writable(path: &Path) -> bool {
    if path.exists() && (!path.is_file() || !writable(path, false)) {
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
    p.is_dir() && writable(p, true)
}
