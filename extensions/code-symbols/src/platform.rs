use std::{fs::File, io, path::Path};

#[cfg(unix)]
pub(crate) fn open_root(path: &Path) -> io::Result<File> { File::open(path) }

#[cfg(unix)]
pub(crate) fn open_child(root: &File, part: &str, directory: bool) -> Option<File> {
    use rustix::fs::{Mode, OFlags, openat};
    let mut flags = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC | OFlags::NOCTTY;
    if directory { flags |= OFlags::DIRECTORY; }
    openat(root, part, flags, Mode::empty()).ok().map(File::from)
}

pub(crate) struct Entry { pub name: String, pub directory: Option<bool> }

#[cfg(unix)]
pub(crate) fn entries(root: &File) -> Vec<Entry> {
    use rustix::fs::{Dir, FileType};
    Dir::read_from(root).into_iter().flatten().take(8192).flatten().filter_map(|entry| {
        let name = entry.file_name().to_str().ok()?.to_owned();
        let directory = match entry.file_type() { FileType::Unknown => None, ty => Some(ty == FileType::Directory) };
        Some(Entry { name, directory })
    }).collect()
}

#[cfg(windows)]
pub(crate) use windows::{entries, open_child, open_root};

#[cfg(windows)]
mod windows {
    use super::*;
    use std::{ffi::OsString, fs::{self, OpenOptions}, os::windows::{ffi::OsStringExt, fs::{MetadataExt, OpenOptionsExt}, io::{AsRawHandle, FromRawHandle}}, ptr::{null, null_mut}};
    use windows_sys::{
        Wdk::{Foundation::OBJECT_ATTRIBUTES, Storage::FileSystem::{FILE_DIRECTORY_FILE, FILE_OPEN, FILE_OPEN_REPARSE_POINT, FILE_SYNCHRONOUS_IO_NONALERT, NtCreateFile}},
        Win32::{Foundation::{HANDLE, UNICODE_STRING}, Storage::FileSystem::*, System::IO::IO_STATUS_BLOCK},
    };

    pub(crate) fn open_root(path: &Path) -> io::Result<File> {
        OpenOptions::new().read(true).custom_flags(FILE_FLAG_BACKUP_SEMANTICS).open(path)
    }

    pub(crate) fn open_child(root: &File, part: &str, directory: bool) -> Option<File> {
        let wide: Vec<u16> = part.encode_utf16().collect();
        let len = u16::try_from(wide.len() * 2).ok()?;
        let name = UNICODE_STRING { Length: len, MaximumLength: len, Buffer: wide.as_ptr().cast_mut() };
        let attr = OBJECT_ATTRIBUTES { Length: std::mem::size_of::<OBJECT_ATTRIBUTES>() as u32,
            RootDirectory: root.as_raw_handle(), ObjectName: &name, Attributes: 0x40, ..Default::default() };
        let mut handle: HANDLE = null_mut();
        let mut status = IO_STATUS_BLOCK::default();
        let options = FILE_SYNCHRONOUS_IO_NONALERT | FILE_OPEN_REPARSE_POINT | if directory { FILE_DIRECTORY_FILE } else { 0 };
        if unsafe { NtCreateFile(&mut handle, FILE_GENERIC_READ | SYNCHRONIZE, &attr, &mut status, null(), 0,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, FILE_OPEN, options, null(), 0) } < 0 { return None; }
        let file = unsafe { File::from_raw_handle(handle) };
        (file.metadata().ok()?.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0).then_some(file)
    }

    fn directory_path(file: &File) -> Option<OsString> {
        let mut path = vec![0u16; 256];
        loop {
            let n = unsafe { GetFinalPathNameByHandleW(file.as_raw_handle(), path.as_mut_ptr(), path.len() as u32, 0) } as usize;
            if n == 0 { return None; }
            if n < path.len() { return Some(OsString::from_wide(&path[..n])); }
            path.resize(n + 1, 0);
        }
    }

    pub(crate) fn entries(root: &File) -> Vec<Entry> {
        directory_path(root).and_then(|path| fs::read_dir(path).ok()).into_iter().flatten().take(8192).flatten().filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let ty = entry.file_type().ok();
            let directory = ty.map(|ty| ty.is_dir());
            Some(Entry { name, directory })
        }).collect()
    }
}
