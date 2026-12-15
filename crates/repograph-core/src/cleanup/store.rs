use super::disk::{self, Dir};
use crate::{
    api::*,
    catalog::CatalogStore,
    error::{invalid, missing},
};
use anyhow::{Context, Result, ensure};
use crate::platform_fs::{Mode, OFlags, catalog_lock, fstat, openat, single_link};
use serde::Serialize;
use std::{
    collections::HashSet,
    fs::{self, File},
    io::{Read, Write},
    path::Path,
    time::SystemTime,
};
pub(super) fn id_ok(id: &str) -> bool {
    let b = id.as_bytes();
    b.len() == 23
        && id.starts_with("tr-")
        && b[3..11].iter().all(u8::is_ascii_digit)
        && b[11] == b'-'
        && b[12..18].iter().all(u8::is_ascii_digit)
        && b[18] == b'-'
        && b[19..]
            .iter()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}
pub(super) fn check_id(id: &str) -> Result<()> {
    if !id_ok(id) {
        return Err(invalid(crate::tr!("cleanup.invalid_batch")));
    }
    Ok(())
}
pub(super) fn new_id() -> String {
    format!(
        "tr-{}-{}",
        chrono::Utc::now().format("%Y%m%d-%H%M%S"),
        hex::encode(&uuid::Uuid::new_v4().as_bytes()[..2])
    )
}
pub(super) fn trash_dir(root: &Path, create: bool) -> Result<Dir> {
    Dir::at(root)?
        .child(".repograph", create)?
        .child("trash", create)
}
pub(super) fn read_batch(dir: &Dir, id: &str) -> Result<TrashBatch> {
    check_id(id)?;
    let dir = match dir.child(id, false) {
        Err(e) if disk::missing(&e) => return Err(missing(id)),
        r => r?,
    };
    let file = dir.end("manifest.json", false)?.open()?;
    let batch: TrashBatch =
        serde_json::from_reader(std::io::BufReader::new(file)).context("read trash manifest")?;
    ensure!(batch.id == id, "trash manifest ID mismatch");
    let mut paths = HashSet::new();
    for item in &batch.items {
        disk::original(&item.path)?;
        ensure!(
            paths.insert(crate::paths::collision_key(&item.path))
                && item.sha256.len() == 64
                && item.sha256.bytes().all(|b| b.is_ascii_hexdigit()),
            "invalid trash item"
        );
        for p in &item.sidecars {
            disk::original(p)?;
            ensure!(
                p.contains(super::sidecars::stem(&item.path)) && paths.insert(crate::paths::collision_key(p)),
                "invalid trash sidecar"
            );
        }
    }
    let restored: HashSet<_> = batch.restored.iter().map(String::as_str).collect();
    ensure!(
        restored.len() == batch.restored.len()
            && batch
                .items
                .iter()
                .filter(|i| restored.contains(i.path.as_str()))
                .count()
                == restored.len(),
        "invalid restore records"
    );
    let remaining = batch
        .items
        .iter()
        .filter(|i| !restored.contains(i.path.as_str()))
        .try_fold(0u64, |n, i| {
            n.checked_add(i.size).context("trash size overflow")
        })?;
    ensure!(
        remaining == batch.bytes,
        "trash manifest byte count mismatch"
    );
    if super::recovery::pending(&dir)? {
        super::recovery::remaining(&dir, batch)
    } else {
        Ok(batch)
    }
}
pub(super) fn save(dir: &Dir, batch: &TrashBatch) -> Result<()> {
    let mut bytes = serde_json::to_vec_pretty(batch)?;
    bytes.push(b'\n');
    dir.atomic("manifest.json", &bytes)?;
    dir.sync()?;
    Ok(())
}
pub(super) fn gitignore(dir: &Dir) -> Result<()> {
    let e = dir.end(".gitignore", false)?;
    match e.open() {
        Ok(f) => {
            let mut content = Vec::with_capacity(3);
            f.take(3).read_to_end(&mut content)?;
            if content == b"*" || content == b"*\n" {
                return Ok(());
            }
        }
        Err(e) if disk::missing(&e) => (),
        Err(e) => return Err(e),
    }
    dir.atomic(".gitignore", b"*\n")
}
#[derive(Serialize)]
struct Acknowledged<'a> {
    path: &'a str,
    reasons: &'a [ProtectReason],
}
#[derive(Serialize)]
struct LogEntry<'a> {
    ts: String,
    action: &'static str,
    batch_id: Option<&'a str>,
    paths: &'a [&'a str],
    bytes: u64,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    acknowledged_reasons: Vec<Acknowledged<'a>>,
}
pub(super) struct Audit(File);
impl Audit {
    fn new(parent: &File) -> Result<Self> {
        let flags = OFlags::WRONLY | OFlags::CREATE | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC;
        #[cfg(unix)]
        let flags = flags | OFlags::APPEND;
        let fd = openat(
            parent,
            "cleanup-log.jsonl",
            flags,
            Mode::from_raw_mode(0o600),
        )
        .map_err(std::io::Error::from)?;
        let f = File::from(fd);
        let m = f.metadata()?;
        ensure!(m.is_file() && single_link(&f)?, "unsafe cleanup log");
        Ok(Self(f))
    }
    pub(super) fn append(
        &mut self,
        action: &'static str,
        id: Option<&str>,
        paths: &[&str],
        bytes: u64,
    ) -> Result<()> {
        self.write(&LogEntry {
            ts: timestamp(SystemTime::now()),
            action,
            batch_id: id,
            paths,
            bytes,
            acknowledged_reasons: Vec::new(),
        })
    }
    pub(super) fn append_batch(&mut self, action: &'static str, batch: &TrashBatch) -> Result<()> {
        let paths: Vec<_> = batch.items.iter().map(|i| i.path.as_str()).collect();
        self.write(&LogEntry {
            ts: timestamp(SystemTime::now()),
            action,
            batch_id: Some(&batch.id),
            paths: &paths,
            bytes: batch.bytes,
            acknowledged_reasons: batch
                .items
                .iter()
                .filter(|i| !i.acknowledged_reasons.is_empty())
                .map(|i| Acknowledged {
                    path: &i.path,
                    reasons: &i.acknowledged_reasons,
                })
                .collect(),
        })
    }
    fn write(&mut self, entry: &LogEntry<'_>) -> Result<()> {
        let mut line = serde_json::to_vec(entry)?;
        line.push(b'\n');
        #[cfg(windows)]
        {
            use std::io::{Seek, SeekFrom};
            self.0.seek(SeekFrom::End(0)).context("seek cleanup log")?;
        }
        let size = self.0.metadata()?.len();
        if let Err(e) = self.0.write_all(&line).and_then(|()| self.0.sync_data()) {
            self.0
                .set_len(size)
                .context("could not revert partial cleanup log entry")?;
            #[cfg(windows)]
            return Err(e).context("write and flush cleanup log");
            #[cfg(unix)]
            return Err(e.into());
        }
        Ok(())
    }
}
pub(super) fn write<T>(
    root: &Path,
    store: &CatalogStore,
    f: impl FnOnce(&Dir, &CatalogFile, &mut Audit, &File) -> Result<T>,
) -> Result<T> {
    let log = store.path.with_file_name("cleanup-log.jsonl");
    ensure!(
        store.path != log && !store.path.starts_with(root.join(".repograph/trash")),
        "catalog conflicts with cleanup storage"
    );
    store.with_locked_catalog(|c, parent| {
        let (_lock, _) = super::tx::lock(&Dir::at(root)?)?;
        let trash = trash_dir(root, true)?;
        let a = fstat(&trash.0)?;
        let b = fstat(parent)?;
        ensure!(
            (a.st_dev, a.st_ino) != (b.st_dev, b.st_ino),
            "catalog inside trash"
        );
        let _trash_lock = catalog_lock(&trash.0)?;
        gitignore(&trash)?;
        let mut audit = Audit::new(parent)?;
        f(&trash, c, &mut audit, parent)
    })
}
pub(super) fn empty_tree(path: &Path) -> Result<bool> {
    for child in fs::read_dir(path)? {
        let child = child?;
        if !child.file_type()?.is_dir() || !empty_tree(&child.path())? {
            return Ok(false);
        }
    }
    Ok(true)
}
