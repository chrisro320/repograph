use std::{fs::{self, File}, io, path::{Path, PathBuf}, process::Command};

fn application_dir(base: Option<PathBuf>) -> Option<PathBuf> {
    base.map(|p| p.join("repograph"))
}

fn windows_base(var: &str) -> Option<PathBuf> {
    cfg!(windows).then(|| std::env::var_os(var)).flatten().map(PathBuf::from).filter(|path| path.is_absolute())
}

pub fn config_dir() -> Option<PathBuf> { application_dir(windows_base("APPDATA").or_else(dirs::config_dir)) }
pub fn data_dir() -> Option<PathBuf> { application_dir(windows_base("APPDATA").or_else(dirs::data_dir)) }
pub fn cache_dir() -> Option<PathBuf> { application_dir(windows_base("LOCALAPPDATA").or_else(dirs::cache_dir)) }

pub fn private_file_options(options: &mut fs::OpenOptions) -> &mut fs::OpenOptions {
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options
}

pub fn private_dir(path: &Path) -> io::Result<()> {
    let builder = fs::DirBuilder::new();
    #[cfg(unix)]
    let mut builder = builder;
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(path)
}

pub fn sync_directory(path: &Path) -> io::Result<()> {
    crate::platform_fs::sync_dir(&crate::platform_fs::open_dir(path)?)
}

pub fn replace_file(source: &Path, target: &Path) -> io::Result<()> {
    #[cfg(windows)]
    {
        use crate::platform_fs::{open_dir, renameat};
        fn parent(path: &Path) -> io::Result<File> {
            let dir = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
            open_dir(if dir.as_os_str().is_empty() { Path::new(".") } else { dir })
        }
        let from = source.file_name().ok_or(io::ErrorKind::InvalidInput)?;
        let to = target.file_name().ok_or(io::ErrorKind::InvalidInput)?;
        renameat(&parent(source)?, from, &parent(target)?, to).map_err(Into::into)
    }
    #[cfg(unix)]
    { fs::rename(source, target) }
}

#[cfg(unix)]
pub(crate) fn read_at(file: &File, buf: &mut [u8], offset: u64) -> io::Result<usize> {
    use std::os::unix::fs::FileExt;
    file.read_at(buf, offset)
}

#[cfg(windows)]
pub(crate) fn read_at(file: &File, buf: &mut [u8], offset: u64) -> io::Result<usize> {
    use std::os::windows::fs::FileExt;
    use std::io::Seek;
    let mut cursor = file;
    let position = cursor.stream_position()?;
    let result = file.seek_read(buf, offset);
    cursor.seek(io::SeekFrom::Start(position))?;
    result
}

pub(crate) fn nonblocking_pipe(pipe: &std::process::ChildStdout) -> io::Result<()> {
    #[cfg(unix)]
    {
        use rustix::fs::{OFlags, fcntl_getfl, fcntl_setfl};
        Ok(fcntl_setfl(pipe, fcntl_getfl(pipe)? | OFlags::NONBLOCK)?)
    }
    #[cfg(windows)]
    { let _ = pipe; Ok(()) }
}

pub(crate) fn pipe_read(pipe: &mut std::process::ChildStdout, buf: &mut [u8]) -> io::Result<usize> {
    use std::io::Read;
    #[cfg(windows)]
    let buf = {
        use std::{os::windows::io::AsRawHandle, ptr::null_mut};
        use windows_sys::Win32::{Foundation::ERROR_BROKEN_PIPE, System::Pipes::PeekNamedPipe};
        let mut available = 0;
        if unsafe { PeekNamedPipe(pipe.as_raw_handle(), null_mut(), 0, null_mut(), &mut available, null_mut()) } == 0 {
            let error = io::Error::last_os_error();
            return if error.raw_os_error() == Some(ERROR_BROKEN_PIPE as i32) { Ok(0) } else { Err(error) };
        }
        let size = buf.len().min(available as usize);
        if size == 0 { return Err(io::ErrorKind::WouldBlock.into()); }
        &mut buf[..size]
    };
    pipe.read(buf)
}

pub fn file_tag(file: &File) -> io::Result<String> {
    crate::identity::Identity::file(file).map(|id| id.tag())
}

mod git;
pub use git::git_program;

pub fn git_command(root: &Path) -> io::Result<Command> {
    let mut command = Command::new(git_program().ok_or(io::ErrorKind::NotFound)?);
    #[cfg(target_os = "linux")]
    command.arg("-C").arg(root);
    #[cfg(not(target_os = "linux"))]
    command.current_dir(root);
    #[cfg(windows)]
    command.args(["-c", "core.longpaths=true"]);
    Ok(command)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn directories_append_app_name_and_match_platform_bases() {
        assert_eq!(application_dir(Some(PathBuf::from("fixture"))), Some(PathBuf::from("fixture/repograph")));
        assert_eq!(application_dir(None), None);
        assert_eq!(config_dir(), application_dir(windows_base("APPDATA").or_else(dirs::config_dir)));
        assert_eq!(data_dir(), application_dir(windows_base("APPDATA").or_else(dirs::data_dir)));
        assert_eq!(cache_dir(), application_dir(windows_base("LOCALAPPDATA").or_else(dirs::cache_dir)));
    }
}
