use super::{
    files::{directory, directory_beneath, regular_beneath},
    skipped,
    swap_disk::{SwapLog, TargetFile, digest, file_path, swap_directory, write},
};
use crate::{error::{conflict, invalid}, paths::normalize};
use anyhow::{Context, Result, ensure};
use chrono::{SecondsFormat, Utc};
use rustix::fs::{FlockOperation, flock};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{self, BufReader, ErrorKind, Read},
    path::Path,
};
use tempfile::Builder;
use uuid::Uuid;

const STALE_TARGET: &str = "目標已更新，請以新版重新試換";
const STALE_SWAP: &str = "目標在套用後又被修改，保留現有內容";

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PreviewSwapState {
    Pending,
    Applied,
    Restored,
    Aborted,
    Unknown,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct PreviewSwap {
    pub id: String,
    pub ts: String,
    pub target: String,
    pub candidate: String,
    pub scene: String,
    pub from_sha: String,
    pub to_sha: String,
    pub state: PreviewSwapState,
    pub undoable: bool,
}

#[derive(Serialize)]
pub struct PreviewSwapList {
    pub swaps: Vec<PreviewSwap>,
}

pub struct SwapCommit {
    swap: PreviewSwap,
    finalization: Result<()>,
}

impl SwapCommit {
    pub fn id(&self) -> &str {
        &self.swap.id
    }

    pub fn finish(self) -> Result<PreviewSwap> {
        self.finalization?;
        Ok(self.swap)
    }
}

pub(super) struct Apply<'a> {
    pub target: &'a str,
    pub from_sha: &'a str,
    pub to_sha: &'a str,
    pub candidate: &'a str,
    pub scene: &'a str,
    pub snapshot: File,
}

#[derive(PartialEq, Eq)]
pub(super) enum ApplyPoint {
    Backup,
    BeforeReplace,
    AfterReplace,
}

pub(super) fn changed_target() -> anyhow::Error {
    conflict(STALE_TARGET)
}

pub(super) fn apply(root: &Path, catalog: &Path, input: Apply<'_>) -> Result<SwapCommit> {
    apply_with(root, catalog, input, |_| Ok(()))
}

pub(super) fn apply_with(
    root: &Path,
    catalog: &Path,
    input: Apply<'_>,
    mut check: impl FnMut(ApplyPoint) -> Result<()>,
) -> Result<SwapCommit> {
    let repo = directory(root)?;
    flock(&repo, FlockOperation::LockExclusive)?;
    let target = TargetFile::at(&repo, Path::new(input.target)).map_err(|e| conflict_on_path(e, STALE_TARGET))?;
    let mut current = target.open().map_err(|e| conflict_on_path(e, STALE_TARGET))?;
    let metadata = current.metadata()?;
    let mut original = Vec::new();
    current.read_to_end(&mut original)?;
    if hex::encode(Sha256::digest(&original)) != input.from_sha {
        return Err(changed_target());
    }
    let swaps = swap_directory(&repo, true)?;
    if !regular_beneath(&swaps, Path::new(".gitignore"))
        .and_then(|mut file| {
            let mut value = [0; 2];
            file.read(&mut value).map(|n| n == 1 && value[0] == b'*')
        }).unwrap_or(false)
    {
        write(&swaps, ".gitignore", &b"*"[..])?;
    }
    let mut swap = PreviewSwap {
        id: Uuid::new_v4().simple().to_string(),
        ts: timestamp(),
        target: input.target.into(),
        candidate: input.candidate.into(),
        scene: input.scene.into(),
        from_sha: input.from_sha.into(),
        to_sha: input.to_sha.into(),
        state: PreviewSwapState::Pending,
        undoable: false,
    };
    let base = file_path(&swaps);
    let draft = Builder::new().prefix(".draft-").tempdir_in(&base)?;
    let dir = directory(draft.path())?;
    check(ApplyPoint::Backup).context("無法備份試換目標，尚未套用")?;
    write(&dir, "original", original.as_slice()).context("無法備份試換目標，尚未套用")?;
    save(&dir, &swap)?;
    fs::rename(draft.path(), base.join(&swap.id))?;
    swaps.sync_all()?;
    check(ApplyPoint::BeforeReplace)?;
    let mut log = SwapLog::open(catalog)?;
    let staged = target.stage(input.snapshot, metadata.permissions())?;
    if target.changed(&metadata, input.from_sha).map_err(|e| conflict_on_path(e, STALE_TARGET))? {
        return Err(changed_target());
    }
    target.replace(staged)?;
    let finalization = (|| {
        target.dir.sync_all()?;
        check(ApplyPoint::AfterReplace)?;
        swap.state = PreviewSwapState::Applied;
        swap.undoable = true;
        save(&dir, &swap)?;
        log.append(&LogEntry::new("apply", &swap))
    })().context("目標已套用，但無法完成套用紀錄");
    Ok(SwapCommit { swap, finalization })
}

pub fn undo_swap(root: &Path, catalog: &Path, id: &str) -> Result<PreviewSwap> {
    if !valid_id(id) {
        return Err(conflict(STALE_SWAP));
    }
    let repo = directory(root)?;
    flock(&repo, FlockOperation::LockExclusive)?;
    let swaps = swap_directory(&repo, false).map_err(|e| conflict_on_path(e, STALE_SWAP))?;
    let dir = directory_beneath(&swaps, Path::new(id)).map_err(|e| conflict_on_path(e, STALE_SWAP))?;
    let mut swap = load(&dir, id)?;
    if swap.state != PreviewSwapState::Applied {
        return Err(conflict(STALE_SWAP));
    }
    let target = TargetFile::at(&repo, Path::new(&swap.target)).map_err(|e| conflict_on_path(e, STALE_SWAP))?;
    let mut current = target.open().map_err(|e| conflict_on_path(e, STALE_SWAP))?;
    let metadata = current.metadata()?;
    if digest(&mut current)? != swap.to_sha {
        return Err(conflict(STALE_SWAP));
    }
    let mut log = SwapLog::open(catalog)?;
    let staged = target.stage(regular_beneath(&dir, Path::new("original"))?, metadata.permissions())?;
    if target.changed(&metadata, &swap.to_sha).map_err(|e| conflict_on_path(e, STALE_SWAP))? {
        return Err(conflict(STALE_SWAP));
    }
    target.replace(staged)?;
    (|| {
        target.dir.sync_all()?;
        swap.state = PreviewSwapState::Restored;
        swap.undoable = false;
        save(&dir, &swap)?;
        log.append(&LogEntry::new("undo", &swap))
    })().context("目標已還原，但無法完成復原紀錄")?;
    Ok(swap)
}

pub fn list_swaps(root: &Path, target: Option<&str>, read_only: bool) -> Result<PreviewSwapList> {
    let repo = directory(root)?;
    flock(&repo, if read_only { FlockOperation::LockShared } else { FlockOperation::LockExclusive })?;
    let target = target.map(|path| filter_path(root, path)).transpose()?;
    let swaps = match swap_directory(&repo, false) {
        Ok(dir) => dir,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(PreviewSwapList { swaps: Vec::new() }),
        Err(e) => return Err(e.into()),
    };
    let mut snapshots = HashMap::<String, Option<String>>::new();
    let mut results = Vec::new();
    for entry in fs::read_dir(file_path(&swaps))? {
        let entry = entry?;
        let name = entry.file_name();
        let Some(id) = name.to_str().filter(|name| valid_id(name)) else { continue };
        if !entry.file_type()?.is_dir() { continue }
        let dir = directory_beneath(&swaps, Path::new(id))?;
        let mut swap = load(&dir, id)?;
        if target.as_ref().is_some_and(|path| path != &swap.target) { continue }
        if matches!(swap.state, PreviewSwapState::Pending | PreviewSwapState::Applied) {
            let sha = match snapshots.get(&swap.target) {
                Some(sha) => sha,
                None => {
                    let sha = match regular_beneath(&repo, Path::new(&swap.target)) {
                        Ok(mut file) => Some(digest(&mut file)?),
                        Err(e) if invalid_target(&e) => None,
                        Err(e) => return Err(e.into()),
                    };
                    snapshots.entry(swap.target.clone()).or_insert(sha)
                }
            }.as_deref();
            let matches_candidate = sha == Some(swap.to_sha.as_str());
            let pending = swap.state == PreviewSwapState::Pending;
            if pending {
                swap.state = if matches_candidate {
                    PreviewSwapState::Applied
                } else if sha == Some(swap.from_sha.as_str()) {
                    PreviewSwapState::Aborted
                } else {
                    PreviewSwapState::Unknown
                };
            }
            swap.undoable = !read_only && swap.state == PreviewSwapState::Applied && matches_candidate;
            if pending && !read_only { save(&dir, &swap)? }
        } else {
            swap.undoable = false;
        }
        results.push(swap);
    }
    results.sort_unstable_by(|a, b| b.ts.cmp(&a.ts).then_with(|| b.id.cmp(&a.id)));
    results.truncate(20);
    Ok(PreviewSwapList { swaps: results })
}

fn filter_path(root: &Path, path: &str) -> Result<String> {
    let error = || invalid("請指定專案內的試換目標檔案。");
    let rel = normalize(path).map_err(|_| error())?;
    if rel.is_empty() || skipped(Path::new(rel.as_ref())) { return Err(error()) }
    match root.join(rel.as_ref()).canonicalize() {
        Ok(path) => {
            let resolved = path.strip_prefix(root).map_err(|_| error())?;
            if skipped(resolved) { return Err(error()) }
            Ok(resolved.to_str().ok_or_else(error)?.to_owned())
        }
        Err(e) if invalid_target(&e) => Ok(rel.into_owned()),
        Err(e) => Err(e.into()),
    }
}

fn valid_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn invalid_target(e: &io::Error) -> bool {
    matches!(e.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory)
        || e.raw_os_error() == Some(rustix::io::Errno::LOOP.raw_os_error())
}

fn conflict_on_path(e: io::Error, message: &str) -> anyhow::Error {
    if invalid_target(&e) { conflict(message) } else { e.into() }
}

fn load(dir: &File, id: &str) -> Result<PreviewSwap> {
    let manifest = regular_beneath(dir, Path::new("manifest.json"))?;
    let swap: PreviewSwap = serde_json::from_reader(BufReader::new(manifest))?;
    ensure!(swap.id == id && !swap.target.is_empty() && normalize(&swap.target)?.as_ref() == swap.target
        && !skipped(Path::new(&swap.target)), "試換紀錄的目標路徑無效");
    Ok(swap)
}

fn save(dir: &File, swap: &PreviewSwap) -> Result<()> {
    write(dir, "manifest.json", serde_json::to_vec(swap)?.as_slice())?;
    Ok(())
}

fn timestamp() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Nanos, true)
}

#[derive(Serialize)]
struct LogEntry<'a> {
    ts: String,
    action: &'static str,
    swap_id: &'a str,
    target: &'a str,
    from_sha: &'a str,
    to_sha: &'a str,
}

impl<'a> LogEntry<'a> {
    fn new(action: &'static str, swap: &'a PreviewSwap) -> Self {
        Self { ts: timestamp(), action, swap_id: &swap.id, target: &swap.target, from_sha: &swap.from_sha, to_sha: &swap.to_sha }
    }
}
