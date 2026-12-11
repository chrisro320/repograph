use std::{fs::File, io, path::Path};
#[cfg(unix)]
use std::{fs::Metadata, os::unix::fs::MetadataExt};

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub(crate) struct Identity {
    pub(crate) inode: (u64, u64),
    bytes: u64,
    mtime: (i64, i64),
    ctime: (i64, i64),
}
impl Identity {
    #[cfg(unix)]
    pub(crate) fn of(m: &Metadata) -> Self {
        Self { inode: (m.dev(), m.ino()), bytes: m.len(), mtime: (m.mtime(), m.mtime_nsec()), ctime: (m.ctime(), m.ctime_nsec()) }
    }

    pub(crate) fn path(path: &Path) -> io::Result<Self> {
        #[cfg(unix)]
        { Ok(Self::of(&path.metadata()?)) }
        #[cfg(windows)]
        { Self::file(&File::open(path)?) }
    }

    pub(crate) fn file(file: &File) -> io::Result<Self> {
        #[cfg(unix)]
        { Ok(Self::of(&file.metadata()?)) }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            let stat = crate::platform_fs::fstat(file)?;
            let meta = file.metadata()?;
            let modified = meta.last_write_time();
            Ok(Self { inode: (stat.st_dev, stat.st_ino), bytes: stat.st_size,
                mtime: ((modified / 10_000_000) as i64, (modified % 10_000_000 * 100) as i64),
                ctime: (stat.st_ctime, stat.st_ctime_nsec) })
        }
    }

    pub(crate) fn tag(self) -> String {
        format!("{:x}-{:x}-{:x}-{:x}-{:x}", self.inode.0, self.inode.1, self.bytes, self.mtime.0, self.mtime.1)
    }

    pub(crate) fn stamp(self) -> [u64; 4] {
        [self.inode.0, self.inode.1, self.ctime.0 as u64, self.ctime.1 as u64]
    }
}
