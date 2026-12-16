mod hash;
use super::{WIDTHS, cache, encode, validate_source};
use crate::{api::FileKind, media::Format, scan::{FileEntry, Repo}};
use anyhow::Result;
pub(crate) use hash::Fingerprint;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{BufReader, BufWriter, Write},
    path::{Path, PathBuf},
    sync::{Arc, RwLock, RwLockReadGuard, atomic::{AtomicBool, Ordering}},
    time::SystemTime,
};

const CACHE: &str = "fingerprints-v1.json";

#[derive(Default)]
pub struct FingerprintIndex {
    pub(crate) hashes: HashMap<Arc<str>, Fingerprint>,
    pub(crate) ready: bool,
}
impl FingerprintIndex {
    pub fn build(repo: &Repo, dir: &Path) -> Self {
        let state = State::default();
        state.populate(repo, dir);
        state.index.into_inner().unwrap()
    }
    pub fn is_ready(&self) -> bool {
        self.ready
    }
}

#[derive(Default)]
struct State {
    index: RwLock<FingerprintIndex>,
    cancelled: AtomicBool,
}

pub struct FingerprintJob(Arc<State>);
impl FingerprintJob {
    pub fn view(&self) -> RwLockReadGuard<'_, FingerprintIndex> {
        self.0.index.read().unwrap()
    }
    pub fn cancel(&self) {
        self.0.cancelled.store(true, Ordering::Relaxed);
    }
}
impl Drop for FingerprintJob {
    fn drop(&mut self) {
        self.cancel();
    }
}

pub struct FingerprintWorker(rayon::ThreadPool);
impl FingerprintWorker {
    pub fn new() -> Result<Self> {
        Ok(Self(rayon::ThreadPoolBuilder::new()
            .num_threads(1)
            .thread_name(|_| "repograph-fingerprints".into())
            .build()?))
    }
    pub fn start(&self, repo: Arc<Repo>, dir: PathBuf) -> FingerprintJob {
        let state = Arc::new(State::default());
        let worker = state.clone();
        self.0.spawn(move || worker.populate(&repo, &dir));
        FingerprintJob(state)
    }
}

#[derive(Serialize, Deserialize)]
struct Cached {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    linked: Option<[u64; 4]>,
    mtime: SystemTime,
    size: u64,
    hash: Option<Fingerprint>,
}
type Records = HashMap<Box<str>, Cached>;

fn preview(dir: &Path, f: &FileEntry) -> Option<PathBuf> {
    WIDTHS.iter().find_map(|&w| {
        cache::cached_preview(dir,f,w)
    })
}
fn compute(repo: &Repo, f: &FileEntry, preview: Option<&Path>) -> Result<Option<Fingerprint>> {
    let source = repo.open_media(&f.path)?;
    let thumbnail;
    let input = if let Some(p) = preview {
        thumbnail = File::open(p)?;
        &thumbnail
    } else {
        &source
    };
    let format = Format::probe(input)?;
    let hash = if matches!(format, Some(Format::Svg | Format::Avif)) {
        None
    } else {
        hash::fingerprint(encode::raster(input, format)?)
    };
    validate_source(repo, &f.path, &source, f.identity)?;
    Ok(hash)
}
fn save(repo: &Repo, dir: &Path, records: &Records) -> Result<()> {
    cache::ensure_outside(&repo.root, dir)?;
    fs::create_dir_all(dir)?;
    let tmp = tempfile::NamedTempFile::new_in(dir)?;
    let mut out = BufWriter::new(tmp.as_file());
    serde_json::to_writer(&mut out, records)?;
    out.flush()?;
    drop(out);
    tmp.persist(dir.join(CACHE))?;
    Ok(())
}

impl State {
    fn publish(&self, f: &FileEntry, hash: Option<Fingerprint>) {
        if let Some(hash) = hash {
            self.index.write().unwrap().hashes.insert(f.path.clone(), hash);
        }
    }
    fn populate(&self, repo: &Repo, dir: &Path) {
        if self.cancelled.load(Ordering::Relaxed) {
            return;
        }
        let disk = cache::ensure_outside(&repo.root, dir).is_ok();
        let mut cached: Records = disk
            .then(|| File::open(dir.join(CACHE)).ok())
            .flatten()
            .and_then(|f| serde_json::from_reader(BufReader::new(f)).ok())
            .unwrap_or_default();
        let old_len = cached.len();
        cached.retain(|p, entry| {
            let Some(f) = repo.file(p) else { return false };
            let current = (f.mtime, f.size) == (entry.mtime, entry.size)
                && entry.linked == f.is_linked().then(|| f.identity.stamp())
                && (f.kind == FileKind::Image || preview(dir, f).is_some());
            if current {
                self.publish(f, entry.hash);
            }
            current
        });
        let mut dirty = cached.len() != old_len;
        for f in &repo.files {
            if self.cancelled.load(Ordering::Relaxed) {
                return;
            }
            if !matches!(f.kind, FileKind::Image | FileKind::Model | FileKind::Video)
                || cached.contains_key(f.path.as_ref())
            {
                continue;
            }
            let preview = if f.kind == FileKind::Image {
                None
            } else if disk && let Some(p) = preview(dir, f) {
                Some(p)
            } else {
                continue;
            };
            if let Ok(hash) = compute(repo, f, preview.as_deref()) {
                self.publish(f, hash);
                if disk {
                    cached.insert(f.path.as_ref().into(), Cached {
                        linked: f.is_linked().then(|| f.identity.stamp()), mtime: f.mtime, size: f.size, hash,
                    });
                    dirty = true;
                }
            }
        }
        if dirty && !self.cancelled.load(Ordering::Relaxed)
            && let Err(e) = save(repo, dir, &cached)
        {
            eprintln!("repograph: cannot cache image fingerprints: {e:#}");
        }
        self.index.write().unwrap().ready = true;
    }
}

#[cfg(test)]
mod tests;
