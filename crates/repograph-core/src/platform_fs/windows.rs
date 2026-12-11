use std::{
    ffi::{CStr, CString, OsString}, fs::{self, File, OpenOptions}, io,
    os::windows::{ffi::{OsStrExt, OsStringExt}, fs::OpenOptionsExt, io::{AsRawHandle, FromRawHandle, OwnedHandle}},
    path::{Component, Path, PathBuf}, ptr::{null, null_mut},
};
use windows_sys::{
    Wdk::{Foundation::OBJECT_ATTRIBUTES, Storage::FileSystem::{FILE_CREATE, FILE_DIRECTORY_FILE, FILE_OPEN, FILE_OPEN_IF, FILE_OPEN_REPARSE_POINT, FILE_SYNCHRONOUS_IO_NONALERT, FILE_WRITE_THROUGH, NtCreateFile, RtlNtStatusToDosErrorNoTeb}},
    Win32::{Foundation::*, Storage::FileSystem::*, System::IO::IO_STATUS_BLOCK},
};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct Errno(u32);
impl Errno {
    pub const NOENT: Self = Self(ERROR_FILE_NOT_FOUND);
    pub const NOTDIR: Self = Self(ERROR_DIRECTORY);
    pub const LOOP: Self = Self(ERROR_CANT_ACCESS_FILE);
    pub const EXIST: Self = Self(ERROR_FILE_EXISTS);
    pub const NOTEMPTY: Self = Self(ERROR_DIR_NOT_EMPTY);

    fn last() -> Self { io::Error::last_os_error().into() }
}
impl From<io::Error> for Errno {
    fn from(error: io::Error) -> Self {
        match error.raw_os_error().map(|code| code as u32) {
            Some(ERROR_PATH_NOT_FOUND) => Self::NOENT,
            Some(ERROR_ALREADY_EXISTS) => Self::EXIST,
            Some(code) => Self(code),
            None => Self(ERROR_INVALID_NAME),
        }
    }
}
impl std::fmt::Display for Errno {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { io::Error::from(*self).fmt(f) }
}
impl std::error::Error for Errno {}
impl From<Errno> for io::Error {
    fn from(error: Errno) -> Self { Self::from_raw_os_error(error.0 as i32) }
}

bitflags::bitflags! {
    #[derive(Clone, Copy)]
    pub(crate) struct OFlags: u32 {
        const RDONLY = 0;
        const WRONLY = 1;
        const RDWR = 2;
        const NOFOLLOW = 4;
        const DIRECTORY = 8;
        const CREATE = 16;
        const EXCL = 32;
        const APPEND = 64;
        const NONBLOCK = 0;
        const NOCTTY = 0;
        const CLOEXEC = 0;
    }
    pub(crate) struct AtFlags: u8 {
        const SYMLINK_NOFOLLOW = 1;
        const REMOVEDIR = 2;
    }
}
pub(crate) struct Mode;
impl Mode {
    pub const fn empty() -> Self { Self }
    pub const fn from_raw_mode(_: u32) -> Self { Self }
}
pub(crate) struct RenameFlags;
impl RenameFlags { pub const NOREPLACE: Self = Self; }

fn checked_name(path: &Path) -> Result<Vec<u16>, Errno> {
    let mut components = path.components();
    let Some(Component::Normal(name)) = components.next() else { return Err(Errno(ERROR_INVALID_NAME)); };
    if components.next().is_some() || name != path.as_os_str() { return Err(Errno(ERROR_INVALID_NAME)); }
    let wide: Vec<_> = name.encode_wide().collect();
    if wide.iter().any(|c| matches!(*c, 0 | 58)) { return Err(Errno(ERROR_INVALID_NAME)); }
    Ok(wide)
}

fn open_relative(dir: &File, path: &Path, access: u32, disposition: u32, options: u32) -> Result<File, Errno> {
    let wide = checked_name(path)?;
    let bytes = u16::try_from(wide.len() * 2).map_err(|_| Errno(ERROR_FILENAME_EXCED_RANGE))?;
    let name = UNICODE_STRING { Length: bytes, MaximumLength: bytes, Buffer: wide.as_ptr().cast_mut() };
    let attr = OBJECT_ATTRIBUTES {
        Length: std::mem::size_of::<OBJECT_ATTRIBUTES>() as u32,
        RootDirectory: dir.as_raw_handle(),
        ObjectName: &name,
        Attributes: 0x40,
        ..Default::default()
    };
    let mut handle: HANDLE = null_mut();
    let mut status = IO_STATUS_BLOCK::default();
    let result = unsafe {
        NtCreateFile(&mut handle, access | SYNCHRONIZE, &attr, &mut status, null(), FILE_ATTRIBUTE_NORMAL,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, disposition,
            options | FILE_SYNCHRONOUS_IO_NONALERT | FILE_OPEN_REPARSE_POINT, null(), 0)
    };
    if result < 0 { return Err(io::Error::from_raw_os_error(unsafe { RtlNtStatusToDosErrorNoTeb(result) } as i32).into()); }
    Ok(unsafe { File::from_raw_handle(handle) })
}

pub(crate) fn open_dir(path: &Path) -> io::Result<File> {
    OpenOptions::new().read(true).custom_flags(FILE_FLAG_BACKUP_SEMANTICS).open(path)
}

pub(crate) fn openat(dir: &File, path: impl AsRef<Path>, flags: OFlags, _: Mode) -> Result<OwnedHandle, Errno> {
    let path = path.as_ref();
    let write = flags.intersects(OFlags::RDWR | OFlags::WRONLY);
    let mut access = if flags.contains(OFlags::WRONLY) { FILE_GENERIC_WRITE } else { FILE_GENERIC_READ };
    if write { access |= FILE_GENERIC_WRITE; }
    if flags.contains(OFlags::APPEND) { access = (access & !FILE_WRITE_DATA) | FILE_APPEND_DATA; }
    let disposition = if flags.contains(OFlags::EXCL) { FILE_CREATE } else if flags.contains(OFlags::CREATE) { FILE_OPEN_IF } else { FILE_OPEN };
    let options = (if flags.contains(OFlags::DIRECTORY) { FILE_DIRECTORY_FILE } else { 0 }) | (if write { FILE_WRITE_THROUGH } else { 0 });
    let file = open_relative(dir, path, access, disposition, options)?;
    if file_info(&file)?.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 { return Err(Errno::LOOP); }
    Ok(file.into())
}

pub(crate) fn mkdirat(dir: &File, path: impl AsRef<Path>, _: Mode) -> Result<(), Errno> {
    open_relative(dir, path.as_ref(), FILE_READ_ATTRIBUTES, FILE_CREATE, FILE_DIRECTORY_FILE | FILE_WRITE_THROUGH).map(drop)
}

pub(crate) fn directory_path(file: &File) -> io::Result<PathBuf> {
    let mut buf = vec![0u16; 256];
    loop {
        let size = unsafe { GetFinalPathNameByHandleW(file.as_raw_handle(), buf.as_mut_ptr(), buf.len() as u32, 0) } as usize;
        if size == 0 { return Err(io::Error::last_os_error()); }
        if size < buf.len() { return Ok(OsString::from_wide(&buf[..size]).into()); }
        buf.resize(size + 1, 0);
    }
}


fn rename(src: &File, old: &Path, dst: &File, new: &Path, replace: bool) -> Result<(), Errno> {
    use windows_sys::Wdk::Storage::FileSystem::{FILE_RENAME_INFORMATION, FILE_RENAME_INFORMATION_0, FILE_RENAME_IGNORE_READONLY_ATTRIBUTE, FILE_RENAME_POSIX_SEMANTICS, FILE_RENAME_REPLACE_IF_EXISTS, FileRenameInformation, FileRenameInformationEx, NtSetInformationFile};
    let new = checked_name(new)?;
    let file = open_relative(src, old, DELETE | FILE_READ_ATTRIBUTES, FILE_OPEN, FILE_WRITE_THROUGH)?;
    let offset = std::mem::offset_of!(FILE_RENAME_INFORMATION, FileName);
    let bytes = offset + std::mem::size_of_val(new.as_slice());
    let size = std::mem::size_of::<FILE_RENAME_INFORMATION>().max(bytes);
    let mut buffer = vec![0usize; size.div_ceil(std::mem::size_of::<usize>())];
    let data = buffer.as_mut_ptr().cast::<FILE_RENAME_INFORMATION>();
    let mut iosb = IO_STATUS_BLOCK::default();
    let flags = FILE_RENAME_REPLACE_IF_EXISTS | FILE_RENAME_POSIX_SEMANTICS | FILE_RENAME_IGNORE_READONLY_ATTRIBUTE;
    unsafe {
        (*data).Anonymous = FILE_RENAME_INFORMATION_0 { Flags: if replace { flags } else { 0 } };
        (*data).RootDirectory = dst.as_raw_handle();
        (*data).FileNameLength = (bytes - offset) as u32;
        std::ptr::copy_nonoverlapping(new.as_ptr(), buffer.as_mut_ptr().cast::<u8>().add(offset).cast::<u16>(), new.len());
        let mut status = NtSetInformationFile(file.as_raw_handle(), &mut iosb, data.cast(), size as u32,
            if replace { FileRenameInformationEx } else { FileRenameInformation });
        if replace && matches!(status, STATUS_INVALID_INFO_CLASS | STATUS_NOT_SUPPORTED | STATUS_NOT_IMPLEMENTED | STATUS_INVALID_PARAMETER) {
            (*data).Anonymous = FILE_RENAME_INFORMATION_0 { Flags: FILE_RENAME_REPLACE_IF_EXISTS };
            status = NtSetInformationFile(file.as_raw_handle(), &mut iosb, data.cast(), size as u32, FileRenameInformation);
        }
        if status < 0 { return Err(io::Error::from_raw_os_error(RtlNtStatusToDosErrorNoTeb(status) as i32).into()); }
    }
    Ok(())
}

pub(crate) fn renameat(src: &File, old: impl AsRef<Path>, dst: &File, new: impl AsRef<Path>) -> Result<(), Errno> {
    rename(src, old.as_ref(), dst, new.as_ref(), true)
}

pub(crate) fn renameat_with(src: &File, old: impl AsRef<Path>, dst: &File, new: impl AsRef<Path>, _: RenameFlags) -> Result<(), Errno> {
    rename(src, old.as_ref(), dst, new.as_ref(), false)
}

pub(crate) fn unlinkat(dir: &File, name: impl AsRef<Path>, flags: AtFlags) -> Result<(), Errno> {
    let name = name.as_ref();
    checked_name(name)?;
    let file = open_relative(dir, name, DELETE | FILE_READ_ATTRIBUTES, FILE_OPEN, FILE_WRITE_THROUGH)?;
    let attributes = file_info(&file)?.dwFileAttributes;
    if (attributes & FILE_ATTRIBUTE_DIRECTORY != 0) != flags.contains(AtFlags::REMOVEDIR) { return Err(Errno::NOTDIR); }
    let info = FILE_DISPOSITION_INFO_EX { Flags: FILE_DISPOSITION_FLAG_DELETE | FILE_DISPOSITION_FLAG_POSIX_SEMANTICS | FILE_DISPOSITION_FLAG_IGNORE_READONLY_ATTRIBUTE };
    if unsafe { SetFileInformationByHandle(file.as_raw_handle(), FileDispositionInfoEx, (&raw const info).cast(), std::mem::size_of_val(&info) as u32) } != 0 {
        return Ok(());
    }
    let info = FILE_DISPOSITION_INFO { DeleteFile: true };
    if unsafe { SetFileInformationByHandle(file.as_raw_handle(), FileDispositionInfo, (&raw const info).cast(), std::mem::size_of_val(&info) as u32) } == 0 {
        return Err(Errno::last());
    }
    Ok(())
}


pub(crate) fn file_info(file: &File) -> Result<BY_HANDLE_FILE_INFORMATION, Errno> {
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 { return Err(Errno::last()); }
    Ok(info)
}

pub(crate) struct Stat {
    pub st_dev: u64,
    pub st_ino: u64,
    pub st_size: u64,
    pub st_ctime: i64,
    pub st_ctime_nsec: i64,
    pub st_mode: u32,
}

pub(crate) fn fstat(file: &File) -> Result<Stat, Errno> {
    let i = file_info(file)?;
    let mut info = FILE_BASIC_INFO::default();
    if unsafe { GetFileInformationByHandleEx(file.as_raw_handle(), FileBasicInfo, (&raw mut info).cast(), std::mem::size_of_val(&info) as u32) } == 0 { return Err(Errno::last()); }
    Ok(Stat {
        st_dev: u64::from(i.dwVolumeSerialNumber),
        st_ino: (u64::from(i.nFileIndexHigh) << 32) | u64::from(i.nFileIndexLow),
        st_size: (u64::from(i.nFileSizeHigh) << 32) | u64::from(i.nFileSizeLow),
        st_ctime: info.ChangeTime / 10_000_000,
        st_ctime_nsec: info.ChangeTime % 10_000_000 * 100,
        st_mode: (if i.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 { 0xa000 } else if i.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0 { 0x4000 } else { 0x8000 })
            | (if i.dwFileAttributes & FILE_ATTRIBUTE_READONLY != 0 { 0o400 } else { 0o600 }),
    })
}

pub(crate) fn statat(dir: &File, name: impl AsRef<Path>, _: AtFlags) -> Result<Stat, Errno> {
    fstat(&open_relative(dir, name.as_ref(), FILE_READ_ATTRIBUTES, FILE_OPEN, 0)?)
}

#[derive(PartialEq)]
pub(crate) enum FileType { RegularFile, Directory, Other }
impl FileType {
    pub(crate) fn from_raw_mode(mode: u32) -> Self {
        match mode & 0xf000 { 0x4000 => Self::Directory, 0x8000 => Self::RegularFile, _ => Self::Other }
    }
}

pub(crate) struct Dir(fs::ReadDir);
pub(crate) struct DirEntry(CString);
impl DirEntry { pub(crate) fn file_name(&self) -> &CStr { &self.0 } }
impl Dir {
    pub(crate) fn new(file: File) -> io::Result<Self> { Self::read_from(&file).map_err(Into::into) }
    pub(crate) fn read_from(file: &File) -> Result<Self, Errno> { Ok(Self(fs::read_dir(directory_path(file)?)?)) }
}
impl Iterator for Dir {
    type Item = io::Result<DirEntry>;
    fn next(&mut self) -> Option<Self::Item> {
        self.0.next().map(|entry| {
            let name = entry?.file_name().into_string().map_err(|_| io::ErrorKind::InvalidData)?;
            Ok(DirEntry(CString::new(name)?))
        })
    }
}
