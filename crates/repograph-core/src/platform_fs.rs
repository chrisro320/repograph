use std::{ffi::{CStr, OsStr}, fs::File, io, path::{Path, PathBuf}};

pub(crate) fn name_path(name: &CStr) -> &OsStr {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        OsStr::from_bytes(name.to_bytes())
    }
    #[cfg(windows)]
    { OsStr::new(name.to_str().expect("directory entry is UTF-8")) }
}

#[cfg(unix)]
pub(crate) use rustix::{fs::{AtFlags, Dir, FileType, Mode, OFlags, RenameFlags, fstat, linkat, mkdirat, openat, renameat, renameat_with, statat, unlinkat}, io::Errno};
#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub(crate) use windows::*;

#[cfg(unix)]
pub(crate) fn open_dir(path: &Path) -> io::Result<File> { File::open(path) }

#[cfg(target_os = "linux")]
pub(crate) fn open_root(path: &Path) -> io::Result<File> {
    use rustix::fs::{CWD, ResolveFlags, openat2};
    openat2(CWD, path, OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC, Mode::empty(), ResolveFlags::NO_SYMLINKS)
        .map(File::from).map_err(io::Error::from)
}

#[cfg(target_os = "linux")]
pub(crate) fn open_beneath(dir: &File, path: &Path, flags: OFlags) -> io::Result<File> {
    use rustix::fs::{ResolveFlags, openat2};
    let path = if path.as_os_str().is_empty() { Path::new(".") } else { path };
    openat2(dir, path, flags | OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NONBLOCK, Mode::empty(), ResolveFlags::BENEATH | ResolveFlags::NO_SYMLINKS)
        .map(File::from).map_err(io::Error::from)
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn open_root(path: &Path) -> io::Result<File> {
    use std::path::Component;
    #[cfg(target_os = "macos")]
    let system_alias = ["tmp", "var"].into_iter().find_map(|dir| path.strip_prefix(Path::new("/").join(dir)).ok().map(|tail| Path::new("/private").join(dir).join(tail)));
    #[cfg(target_os = "macos")]
    let path = system_alias.as_deref().unwrap_or(path);
    let mut base = PathBuf::new();
    let mut parts = path.components().peekable();
    while matches!(parts.peek(), Some(Component::Prefix(_) | Component::RootDir | Component::CurDir)) {
        base.push(parts.next().unwrap().as_os_str());
    }
    let dir = open_dir(if base.as_os_str().is_empty() { Path::new(".") } else { &base })?;
    open_components(&dir, parts, OFlags::DIRECTORY)
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn open_beneath(dir: &File, path: &Path, flags: OFlags) -> io::Result<File> {
    open_components(dir, path.components(), flags)
}

#[cfg(not(target_os = "linux"))]
fn open_components<'a>(dir: &File, parts: impl Iterator<Item = std::path::Component<'a>>, flags: OFlags) -> io::Result<File> {
    let mut parts = parts.peekable();
    let mut dir = dir.try_clone()?;
    while let Some(part) = parts.next() {
        let name = match part {
            std::path::Component::Normal(name) => name,
            _ => return Err(io::ErrorKind::InvalidInput.into()),
        };
        let flags = if parts.peek().is_some() { OFlags::DIRECTORY } else { flags };
        dir = openat(&dir, name, flags | OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::CLOEXEC | OFlags::NONBLOCK, Mode::empty())
            .map(File::from).map_err(io::Error::from)?;
    }
    Ok(dir)
}

#[cfg(target_os = "linux")]
pub(crate) fn directory_path(file: &File) -> io::Result<PathBuf> {
    use std::os::fd::AsRawFd;
    Ok(PathBuf::from(format!("/proc/self/fd/{}", file.as_raw_fd())))
}

#[cfg(target_os = "macos")]
pub(crate) fn directory_path(file: &File) -> io::Result<PathBuf> {
    use std::{ffi::{CStr, OsStr}, os::unix::{ffi::OsStrExt, io::AsRawFd}};
    let mut path = [0; libc::PATH_MAX as usize];
    if unsafe { libc::fcntl(file.as_raw_fd(), libc::F_GETPATH, path.as_mut_ptr()) } < 0 {
        return Err(io::Error::last_os_error());
    }
    let cstr = CStr::from_bytes_until_nul(&path).map_err(|_| io::ErrorKind::InvalidData)?;
    Ok(PathBuf::from(OsStr::from_bytes(cstr.to_bytes())))
}

pub(crate) fn real_directory_path(file: &File) -> io::Result<PathBuf> {
    #[cfg(target_os = "linux")]
    { directory_path(file)?.read_link() }
    #[cfg(not(target_os = "linux"))]
    { directory_path(file) }
}

pub(crate) fn sync_dir(dir: &File) -> io::Result<()> {
    #[cfg(unix)]
    { dir.sync_all() }
    #[cfg(windows)]
    { let _ = dir; Ok(()) }
}

pub(crate) fn catalog_lock(dir: &File) -> io::Result<File> {
    lock_dir(dir, false)
}

pub(crate) fn lock_dir(dir: &File, shared: bool) -> io::Result<File> {
    #[cfg(unix)]
    let lock = dir.try_clone()?;
    #[cfg(windows)]
    let lock = File::from(openat(dir, ".catalog.lock", OFlags::RDWR | OFlags::NOFOLLOW | OFlags::CREATE, Mode::empty())?);
    if shared { lock.lock_shared()?; } else { lock.lock()?; }
    Ok(lock)
}

pub(crate) fn permissions_mode(metadata: &std::fs::Metadata) -> u32 {
    #[cfg(unix)]
    { use std::os::unix::fs::PermissionsExt; metadata.permissions().mode() }
    #[cfg(windows)]
    { if metadata.permissions().readonly() { 0o400 } else { 0o600 } }
}

pub(crate) fn apply_mode(file: &File, mode: u32) -> io::Result<()> {
    #[cfg(unix)]
    { use std::os::unix::fs::PermissionsExt; file.set_permissions(std::fs::Permissions::from_mode(mode)) }
    #[cfg(windows)]
    {
        let mut permissions = file.metadata()?.permissions();
        permissions.set_readonly(mode & 0o200 == 0);
        file.set_permissions(permissions)
    }
}

pub(crate) fn single_link(file: &File) -> io::Result<bool> {
    #[cfg(unix)]
    { use std::os::unix::fs::MetadataExt; Ok(file.metadata()?.nlink() == 1) }
    #[cfg(windows)]
    { Ok(file_info(file)?.nNumberOfLinks == 1) }
}
