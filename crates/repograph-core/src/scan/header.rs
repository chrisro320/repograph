use crate::platform::read_at;
use std::{fs::File, io, sync::LazyLock};

pub(crate) const LIMIT: usize = 8192;
pub(crate) const CONTENT_LIMIT: u64 = 2 * 1024 * 1024;

pub(super) fn scan(path: &std::path::Path) -> io::Result<File> {
    #[cfg(target_os = "linux")]
    {
        use rustix::fs::{CWD, Mode, OFlags, ResolveFlags, openat2};
        Ok(openat2(CWD, path, OFlags::RDONLY | OFlags::NONBLOCK | OFlags::CLOEXEC, Mode::empty(), ResolveFlags::NO_SYMLINKS)?.into())
    }
    #[cfg(not(target_os = "linux"))]
    {
        use crate::platform_fs::{OFlags, open_beneath, open_root};
        let parent = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
        let name = path.file_name().ok_or(io::ErrorKind::InvalidInput)?;
        open_beneath(&open_root(parent)?, name.as_ref(), OFlags::empty())
    }
}

pub(super) fn read<'a>(file: &File, mut buf: &'a mut [u8], size: u64) -> io::Result<&'a [u8]> {
    let size = size.min(buf.len() as u64) as usize;
    buf = &mut buf[..size];
    let mut used = 0;
    while used < buf.len() {
        match read_at(file, &mut buf[used..], used as u64) {
            Ok(0) => break,
            Ok(n) => used += n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }
    Ok(&buf[..used])
}

pub fn private_file(fd: &File) -> io::Result<bool> {
    let mut offset = 0;
    private_stream(|buf| {
        let n = read_at(fd, buf, offset)?;
        offset += n as u64;
        Ok(n)
    }, || fd.metadata().map(|m| m.len()))
}

pub(super) fn pem_container(bytes: &[u8]) -> bool {
    static BEGIN: LazyLock<regex::bytes::Regex> = LazyLock::new(||
        regex::bytes::Regex::new(r"(?m-u)^(?:\xEF\xBB\xBF)?[ \t]*-----BEGIN ").unwrap());
    BEGIN.is_match(bytes)
}

pub(crate) fn private_stream(
    mut read: impl FnMut(&mut [u8]) -> io::Result<usize>,
    size: impl Fn() -> io::Result<u64>,
) -> io::Result<bool> {
    const OVERLAP: usize = b"PRIVATE KEY BLOCK-----".len() - 1;
    static END: LazyLock<regex::bytes::Regex> = LazyLock::new(||
        regex::bytes::Regex::new(r"PRIVATE KEY(?: BLOCK)?-----").unwrap());
    let mut buf = [0; OVERLAP + LIMIT];
    let mut total = 0;
    let mut prefix = 0;
    loop {
        let cap = LIMIT.min((CONTENT_LIMIT + 1 - total) as usize);
        let mut count = 0;
        while count < cap {
            match read(&mut buf[prefix + count..prefix + cap]) {
                Ok(0) => break,
                Ok(n) => count += n,
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(e) => return Err(e),
            }
        }
        let end = prefix + count;
        let block = &buf[..end];
        if total == 0 {
            if private_key_header(block) { return Ok(true); }
            if count < cap || !pem_container(block) { return Ok(false); }
            if size()? > CONTENT_LIMIT { return Ok(true); }
        }
        total += count as u64;
        if total > CONTENT_LIMIT || END.is_match(block) { return Ok(true); }
        if count < cap { return Ok(false); }
        buf.copy_within(end - OVERLAP..end, 0);
        prefix = OVERLAP;
    }
}

pub fn private_key_header(bytes: &[u8]) -> bool {
    static PEM: LazyLock<regex::bytes::Regex> = LazyLock::new(||
        regex::bytes::Regex::new(r"(?m-u)^(?:\xEF\xBB\xBF)?[ \t]*-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----").unwrap());
    PEM.is_match(bytes)
}
