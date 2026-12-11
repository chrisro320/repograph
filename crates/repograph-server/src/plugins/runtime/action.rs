use super::{CancellationToken, Prepared, Proposal, denied, grant_error, invalid};
use crate::{error::{Fault, classify}, plugins::{malformed, storage}};
use anyhow::Result;
use axum::http::StatusCode;
use repograph_core::{cleanup::{TxEngine, TxKind, TxOperation}, config::Settings, plugins::{CapabilitySet, Point, Program, Registry}, scan::Repo};
#[cfg(unix)]
use rustix::fs::{Mode, OFlags};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{collections::{BTreeMap, BTreeSet}, fs, io::{self, Read}, path::{Path, PathBuf}};
#[cfg(unix)]
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
#[cfg(windows)]
use std::os::windows::{ffi::OsStringExt, fs::OpenOptionsExt, io::AsRawHandle};
use tempfile::TempDir;

const STAGED_LIMIT: u64 = 256 * 1024 * 1024;
const PROPOSED_LIMIT: usize = 500;

#[derive(Deserialize, Serialize)]
pub struct Plan { pub summary: String, pub operations: Vec<TxOperation> }
#[derive(Serialize)]
pub struct ActionResult { #[serde(flatten)] pub plan: Plan, pub batch_id: Option<String>, pub ignored_optional_capabilities: CapabilitySet }
pub struct Staged { pub label: String, pub summary: String, pub operations: Vec<TxOperation>, pub skipped: usize, pub stage: TempDir, pub ignored_optional_capabilities: CapabilitySet }
#[derive(Deserialize)]
struct ImportItem { dest_path: String, staged_file: String, derived_from: String }
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Imported { staged_items: Vec<Value>, dedup_skipped: usize }

pub fn valid_path(path: &str) -> bool {
    !path.contains('\\') && !path.chars().any(char::is_control) && path.split('/').all(|p| !matches!(p, "" | "." | "..")) && repograph_core::paths::normalize(path).is_ok()
}
fn incomplete() -> Fault { Fault(StatusCode::BAD_GATEWAY, "invalid_operation", "外掛回應不完整或包含未選取的變更；取代與刪除須附原檔指紋，請更新外掛後重試。".into()) }
fn relative_name(path: &Path, stage: &Path) -> Option<String> {
    let rel = path.strip_prefix(stage).ok()?.to_str()?;
    #[cfg(windows)]
    let normalized = rel.replace('\\', "/");
    #[cfg(windows)]
    let rel = normalized.as_str();
    valid_path(rel).then(|| rel.to_owned())
}

#[cfg(windows)]
fn checked_windows_file(path: &Path, expected: &Path) -> Option<fs::File> {
    use windows_sys::Win32::Storage::FileSystem::{BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_REPARSE_POINT,
        FILE_FLAG_OPEN_REPARSE_POINT, GetFileInformationByHandle, GetFinalPathNameByHandleW};
    let file = fs::OpenOptions::new().read(true).custom_flags(FILE_FLAG_OPEN_REPARSE_POINT).open(path).ok()?;
    if !file.metadata().ok()?.is_file() { return None; }
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0
        || info.nNumberOfLinks != 1 || info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 { return None; }
    let mut name = vec![0u16; 32_768];
    let len = unsafe { GetFinalPathNameByHandleW(file.as_raw_handle(), name.as_mut_ptr(), name.len() as u32, 0) } as usize;
    (len != 0 && len < name.len() && Path::new(&std::ffi::OsString::from_wide(&name[..len])) == expected).then_some(file)
}

fn staged_name(name: &str, stage: &Path) -> Option<String> {
    let path = Path::new(name);
    let rel = relative_name(path, stage)?;
    #[cfg(unix)]
    let valid = path.canonicalize().ok().as_deref() == Some(path) && fs::symlink_metadata(path).is_ok_and(|m| m.is_file() && m.nlink() == 1);
    #[cfg(windows)]
    let valid = checked_windows_file(path, &stage.canonicalize().ok()?.join(&rel)).is_some();
    valid.then_some(rel)
}
fn convert(plan: &mut Plan, stage: &Path, targets: &BTreeMap<&str, Option<String>>) -> Result<()> {
    if plan.summary.trim().is_empty() { return Err(incomplete().into()); }
    for op in &mut plan.operations {
        let Some(sha) = targets.get(op.target_path.as_str()) else { return Err(incomplete().into()) };
        if op.expected_from_sha != *sha || (op.op == TxKind::Create) != sha.is_none() || (op.op == TxKind::DeleteToTrash) != op.staged_file.is_none() { return Err(incomplete().into()); }
        if let Some(name) = &mut op.staged_file { *name = staged_name(name, stage).ok_or_else(incomplete)?; }
    }
    Ok(())
}
fn imported(value: Value, stage: &Path, dest: &str) -> Result<(Vec<ImportItem>, usize)> {
    let Imported { staged_items, dedup_skipped } = serde_json::from_value(value).map_err(|_| malformed())?;
    let prefix = format!("{dest}/");
    let mut seen = BTreeSet::new();
    let mut items = Vec::with_capacity(staged_items.len());
    for item in staged_items {
        let ImportItem { dest_path, staged_file, derived_from } = serde_json::from_value(item).map_err(|_| malformed())?;
        let staged = staged_name(&staged_file, stage).ok_or_else(malformed)?;
        if !valid_path(&dest_path) || !dest_path.starts_with(&prefix) || derived_from.trim().is_empty() || !seen.insert(dest_path.clone()) { return Err(malformed().into()); }
        items.push(ImportItem { dest_path, staged_file: staged, derived_from });
    }
    if items.is_empty() { return Err(malformed().into()); }
    Ok((items, dedup_skipped))
}
fn sha256(path: &Path) -> Result<String> {
    let mut hasher = Sha256::new();
    io::copy(&mut fs::File::open(path)?, &mut hasher)?;
    Ok(hex::encode(hasher.finalize()))
}
fn preview(root: &Path, registry: &Registry, program: &Program, stage: &Path, operations: &[TxOperation], settings: &Settings) -> Result<()> {
    if operations.is_empty() { return Ok(()); }
    registry.with_grant(&program.id, &program.revision, || { TxEngine::new(root, true).preview(stage, operations, settings).map_err(classify)?; Ok(()) }).map_err(grant_error)?;
    Ok(())
}
fn commit(root: &Path, registry: &Registry, program: &Program, staged: &Staged, settings: &Settings, read_only: bool) -> Result<String> {
    if read_only { return Err(denied("目前為唯讀模式，請以可寫模式開啟專案再套用。").into()); }
    registry.with_grant(&program.id, &program.revision, || Ok(TxEngine::new(root, false).commit(staged.stage.path(), &staged.operations, settings, &staged.label).map_err(classify)?)).map_err(|e| grant_error(e).into())
}
fn copy_staged(name: &str, turn: &Path, stage: &Path) -> Option<String> {
    let path = Path::new(name);
    let rel = relative_name(path, turn)?;
    let expected = turn.join(&rel);
    #[cfg(unix)]
    let mut file = fs::File::from(rustix::fs::open(path, OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC, Mode::empty()).ok()?);
    #[cfg(windows)]
    let mut file = checked_windows_file(path, &expected)?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() > STAGED_LIMIT { return None; }
    #[cfg(unix)]
    if meta.nlink() != 1 { return None; }
    #[cfg(target_os = "linux")]
    {
        use std::os::fd::AsRawFd;
        if fs::read_link(format!("/proc/self/fd/{}", file.as_raw_fd())).ok()? != expected { return None; }
    }
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::ffi::OsStrExt;
        if Path::new(std::ffi::OsStr::from_bytes(rustix::fs::getpath(&file).ok()?.to_bytes())) != expected { return None; }
    }
    let dest = stage.join(&rel);
    fs::create_dir_all(dest.parent()?).ok()?;
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    options.mode(0o600);
    let mut out = options.open(&dest).ok()?;
    io::copy(&mut (&mut file).take(STAGED_LIMIT), &mut out).ok()?;
    Some(rel)
}

pub struct Grant { root: PathBuf, registry: Registry, program: Program }
impl Grant {
    pub fn new(root: PathBuf, registry: Registry, program: Program) -> Self { Self { root, registry, program } }
    pub fn commit(&self, staged: &Staged, settings: &Settings, read_only: bool) -> Result<String> {
        commit(&self.root, &self.registry, &self.program, staged, settings, read_only)
    }
    pub fn adopt(&self, repo: &Repo, label: String, proposal: Proposal, state: &Path) -> Result<Staged> {
        let turn = proposal.dir().canonicalize().map_err(|_| incomplete())?;
        let (summary, mut operations) = (proposal.summary.clone(), proposal.operations.clone());
        if operations.len() > PROPOSED_LIMIT { return Err(incomplete().into()); }
        let stage = tempfile::Builder::new().prefix("stage-").tempdir_in(state).map_err(|_| storage())?;
        let engine = TxEngine::new(&self.root, true);
        let mut seen = BTreeSet::new();
        for op in &mut operations {
            if !valid_path(&op.target_path) || !seen.insert(op.target_path.clone()) || !op.sidecars.is_empty() || op.derived_from.is_some()
                || (op.op == TxKind::DeleteToTrash) != op.staged_file.is_none() { return Err(incomplete().into()); }
            let current = if self.root.join(&op.target_path).try_exists()? {
                repo.open(&op.target_path).map_err(|_| Fault(StatusCode::UNPROCESSABLE_ENTITY, "protected", format!("助理不能修改「{}」：私鑰或不在掃描範圍內的檔案只提供檔案資訊。", op.target_path)))?;
                Some(engine.fingerprint(&op.target_path, &repo.settings)?)
            } else { None };
            if op.expected_from_sha != current || (op.op == TxKind::Create) != current.is_none() {
                return Err(Fault(StatusCode::CONFLICT, "conflict", format!("「{}」在助理讀取後已經變更，請再問一次讓助理讀取最新內容。", op.target_path)).into());
            }
            if let Some(name) = &mut op.staged_file { *name = copy_staged(name, &turn, stage.path()).ok_or_else(incomplete)?; }
        }
        drop(proposal);
        preview(&self.root, &self.registry, &self.program, stage.path(), &operations, &repo.settings)?;
        let summary = if summary.trim().is_empty() { format!("修改 {} 個檔案", operations.len()) } else { summary };
        Ok(Staged { label, summary, operations, skipped: 0, stage, ignored_optional_capabilities: CapabilitySet::new() })
    }
}
impl Prepared {
    pub fn fingerprint(&self, path: &str, settings: &Settings) -> Result<String> {
        self.require_project_read()?;
        if !valid_path(path) { return Err(invalid("請提供不含上層目錄的專案相對路徑。").into()); }
        TxEngine::new(&self.root, true).fingerprint(path, settings)
    }
    fn checked(&self, stage: &Path, operations: &[TxOperation], settings: &Settings) -> Result<()> {
        preview(&self.root, &self.registry, &self.resolved.program, stage, operations, settings)
    }
    pub async fn plan_action(&self, settings: &Settings, paths: &[String], action_id: Option<&str>, cancel: CancellationToken) -> Result<Staged> {
        if self.point() != Point::FileAction || !self.stage_write() { return Err(denied("請選擇已授權暫存寫入的檔案動作外掛。").into()); }
        let actions = &self.manifest().file_action.as_ref().ok_or_else(|| invalid("外掛未列出可用的檔案動作。"))?.actions;
        let action = match (actions.as_slice(), action_id) { ([a], None) => Some(a), (_, Some(id)) => actions.iter().find(|a| a.id == id), _ => None }.ok_or_else(|| invalid("請以 --action-id 選擇外掛已宣告的動作。"))?;
        if paths.is_empty() || (!action.multi_select && paths.len() != 1) { return Err(invalid("請選取此動作可接受的檔案數量。").into()); }
        let mut targets = BTreeMap::new();
        for name in paths {
            if !valid_path(name) || !action.accepts_extensions.iter().any(|ext| Path::new(name).extension().and_then(|s| s.to_str()).is_some_and(|s| s.eq_ignore_ascii_case(ext))) { return Err(invalid("請選擇動作支援的副檔名並使用專案相對路徑。").into()); }
            let sha = if self.root.join(name).try_exists()? { Some(self.fingerprint(name, settings)?) } else { None };
            if targets.insert(name.as_str(), sha).is_some() { return Err(invalid("請勿重複選取同一個檔案。").into()); }
        }
        let params = json!({"action_id":action.id,"targets":targets.iter().map(|(path,sha)|json!({"path":path,"sha256":sha})).collect::<Vec<_>>()});
        let mut output = self.run("plan_action", vec![params], cancel.clone(), |value, stage| {
            let mut plan: Plan = serde_json::from_value(value).map_err(|_| malformed())?;
            convert(&mut plan, stage, &targets)?;
            Ok(plan)
        }).await?;
        if cancel.is_cancelled() { return Err(denied("工作已取消。").into()); }
        let plan = output.results.pop().expect("one shot");
        self.checked(output.stage.path(), &plan.operations, settings)?;
        Ok(Staged { label: action.label.clone(), summary: plan.summary, operations: plan.operations, skipped: 0, stage: output.stage, ignored_optional_capabilities: output.ignored_optional_capabilities })
    }
    pub async fn stage_import(&self, settings: &Settings, dest: &str, cancel: CancellationToken) -> Result<Staged> {
        if self.point() != Point::Importer || !self.stage_write() || self.source.is_none() { return Err(denied("請選擇已授權暫存寫入的匯入外掛。").into()); }
        if !valid_path(dest) { return Err(invalid("請選擇專案裡的目的資料夾。").into()); }
        let label = self.manifest().importer.as_ref().ok_or_else(|| invalid("外掛未列出匯入功能。"))?.label.clone();
        let mut output = self.run("stage_import", vec![json!({"source_ref":"/source","dest_prefix":dest})], cancel.clone(), |value, stage| imported(value, stage, dest)).await?;
        if cancel.is_cancelled() { return Err(denied("工作已取消。").into()); }
        let (items, mut skipped) = output.results.pop().expect("one shot");
        let stage = output.stage.path();
        let (mut added, mut replaced) = (0, 0);
        let mut operations = Vec::with_capacity(items.len());
        for ImportItem { dest_path: target, staged_file: staged, derived_from } in items {
            let current = if self.root.join(&target).try_exists()? { Some(self.fingerprint(&target, settings)?) } else { None };
            let op = match &current {
                Some(sha) if *sha == sha256(&stage.join(&staged))? => { skipped += 1; continue }
                Some(_) => { replaced += 1; TxKind::Replace }
                None => { added += 1; TxKind::Create }
            };
            operations.push(TxOperation { op, target_path: target, expected_from_sha: current, staged_file: Some(staged), sidecars: vec![], derived_from: Some(derived_from) });
        }
        self.checked(stage, &operations, settings)?;
        let summary = format!("新增 {added} 個、取代 {replaced} 個，內容相同略過 {skipped} 個");
        Ok(Staged { label, summary, operations, skipped, stage: output.stage, ignored_optional_capabilities: output.ignored_optional_capabilities })
    }
    pub fn commit(&self, staged: &Staged, settings: &Settings, read_only: bool) -> Result<String> {
        commit(&self.root, &self.registry, &self.resolved.program, staged, settings, read_only)
    }
    pub async fn action(&self, settings: &Settings, paths: &[String], action_id: Option<&str>, dry_run: bool, read_only: bool, cancel: CancellationToken) -> Result<ActionResult> {
        if !dry_run && read_only { return Err(denied("目前為唯讀模式；請先乾跑，或以可寫模式開啟專案。").into()); }
        let staged = self.plan_action(settings, paths, action_id, cancel).await?;
        self.finish(staged, settings, dry_run, read_only)
    }
    pub async fn import(&self, settings: &Settings, dest: &str, dry_run: bool, read_only: bool, cancel: CancellationToken) -> Result<ActionResult> {
        if !dry_run && read_only { return Err(denied("目前為唯讀模式；請先乾跑，或以可寫模式開啟專案。").into()); }
        let staged = self.stage_import(settings, dest, cancel).await?;
        self.finish(staged, settings, dry_run, read_only)
    }
    fn finish(&self, staged: Staged, settings: &Settings, dry_run: bool, read_only: bool) -> Result<ActionResult> {
        let batch_id = if dry_run || staged.operations.is_empty() { None } else { Some(self.commit(&staged, settings, read_only)?) };
        let Staged { summary, operations, ignored_optional_capabilities, .. } = staged;
        Ok(ActionResult { plan: Plan { summary, operations }, batch_id, ignored_optional_capabilities })
    }
}
pub fn undo(root: &Path, batch: &str, read_only: bool) -> Result<()> {
    if read_only { return Err(denied("目前為唯讀模式，請以可寫模式開啟專案再復原。").into()); }
    TxEngine::new(root, read_only).undo(batch)
}

#[cfg(all(test, unix))]
#[path = "action_tests.rs"]
mod tests;
