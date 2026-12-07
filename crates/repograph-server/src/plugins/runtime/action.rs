use super::{CancellationToken, Prepared, denied, grant_error, invalid};
use crate::{error::Fault, plugins::malformed};
use anyhow::Result;
use axum::http::StatusCode;
use repograph_core::{cleanup::{TxEngine, TxKind, TxOperation}, config::Settings, plugins::{CapabilitySet, Point}};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{collections::BTreeMap, fs, os::unix::fs::MetadataExt, path::Path};

#[derive(Deserialize, Serialize)]
pub struct Plan { pub summary: String, pub operations: Vec<TxOperation> }
#[derive(Serialize)]
pub struct ActionResult { #[serde(flatten)] pub plan: Plan, pub batch_id: Option<String>, pub ignored_optional_capabilities: CapabilitySet }
pub fn valid_path(path: &str) -> bool {
    !path.contains('\\') && !path.chars().any(char::is_control) && path.split('/').all(|p| !matches!(p, "" | "." | "..")) && repograph_core::paths::normalize(path).is_ok()
}
fn incomplete() -> Fault { Fault(StatusCode::BAD_GATEWAY, "invalid_operation", "外掛回應不完整或包含未選取的變更；取代與刪除須附原檔指紋，請更新外掛後重試。".into()) }
fn convert(plan: &mut Plan, stage: &Path, targets: &BTreeMap<&str, Option<String>>) -> Result<()> {
    if plan.summary.trim().is_empty() || plan.operations.is_empty() { return Err(incomplete().into()); }
    for op in &mut plan.operations {
        let Some(sha) = targets.get(op.target_path.as_str()) else { return Err(incomplete().into()) };
        if op.expected_from_sha != *sha || (op.op == TxKind::Create) != sha.is_none() || (op.op == TxKind::DeleteToTrash) != op.staged_file.is_none() { return Err(incomplete().into()); }
        if let Some(name) = &mut op.staged_file {
            let path = Path::new(name);
            let rel = path.strip_prefix(stage).ok().and_then(Path::to_str).filter(|s| valid_path(s)).ok_or_else(incomplete)?;
            if path.canonicalize().ok().as_deref() != Some(path) || !fs::symlink_metadata(path).is_ok_and(|m| m.is_file() && m.nlink() == 1) { return Err(incomplete().into()); }
            *name = rel.to_owned();
        }
    }
    Ok(())
}
impl Prepared {
    pub fn fingerprint(&self, path: &str, settings: &Settings) -> Result<String> {
        self.require_project_read()?;
        if !valid_path(path) { return Err(invalid("請提供不含上層目錄的專案相對路徑。").into()); }
        TxEngine::new(&self.root, true).fingerprint(path, settings)
    }
    pub async fn action(&self, settings: &Settings, paths: &[String], action_id: Option<&str>, dry_run: bool, read_only: bool, cancel: CancellationToken) -> Result<ActionResult> {
        if !dry_run && read_only { return Err(denied("目前為唯讀模式；請先乾跑，或以可寫模式開啟專案。").into()); }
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
        let tx = TxEngine::new(&self.root, read_only);
        let program = &self.resolved.program;
        let batch_id = self.registry.with_grant(&program.id, &program.revision, || {
            Ok(if dry_run { tx.preview(output.stage.path(), &plan.operations, settings).map_err(crate::error::classify)?; None } else { Some(tx.commit(output.stage.path(), &plan.operations, settings).map_err(crate::error::classify)?) })
        }).map_err(grant_error)?;
        Ok(ActionResult { plan, batch_id, ignored_optional_capabilities: output.ignored_optional_capabilities })
    }
}
pub fn undo(root: &Path, batch: &str, read_only: bool) -> Result<()> {
    if read_only { return Err(denied("目前為唯讀模式，請以可寫模式開啟專案再復原。").into()); }
    TxEngine::new(root, read_only).undo(batch)
}

#[cfg(test)]
#[path = "action_tests.rs"]
mod tests;
