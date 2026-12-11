mod action;
mod breaker;
mod sandbox;
mod session;

pub use action::{ActionResult, Grant, Staged, undo, valid_path};
pub(crate) use action::render_label;
pub use session::{Link, Outcome, Proposal, Session, Sessions, TurnEvent, TurnImage};
pub use tokio_util::sync::CancellationToken;
use crate::{error::{Fault, classify}, plugins::{Process, malformed, stopped, storage, timed_out}};
use anyhow::Result;
use axum::http::StatusCode;
use breaker::Event;
use repograph_core::{error::DomainError, plugins::{CapabilitySet, Lifecycle, Manifest, PermissionKind, Point, PointProgram, Registry}, thumbs::cache::ensure_outside};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{path::{Path, PathBuf}, time::Duration};
use tempfile::TempDir;

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum FileSource { WorktreeFile }

pub fn capabilities() -> CapabilitySet { ["worktree_file", "stage_write"].map(String::from).into() }
pub fn invalid_reply() -> anyhow::Error { malformed().into() }

fn fields(value: &Value, allowed: &[&str]) -> bool {
    value.as_object().is_some_and(|obj| obj.keys().all(|k| allowed.contains(&k.as_str())))
}
fn text(value: &Value) -> bool { value.as_str().is_some_and(|s| !s.is_empty()) }
fn line(v: &Value) -> bool { v.as_u64().and_then(|n| usize::try_from(n).ok()).is_some_and(|n| n > 0) }
fn valid_entry(point: Point, v: &Value) -> bool {
    if !v["path"].as_str().is_some_and(valid_path) { return false; }
    if point == Point::Check {
        fields(v, &["rule_id", "severity", "path", "line", "message", "quick_fix_action"])
            && matches!(v["severity"].as_str(), Some("info" | "warning" | "error")) && text(&v["rule_id"]) && text(&v["message"])
            && v.get("line").is_none_or(|l| l.as_u64().is_some_and(|n| n > 0))
            && v.get("quick_fix_action").is_none_or(Value::is_string)
    } else {
        fields(v, &["path", "facets", "text_excerpt", "refs", "symbols"]) && v["facets"].is_object()
            && v.get("text_excerpt").is_none_or(Value::is_string)
            && v.get("symbols").is_none_or(|s| s.as_array().is_some_and(|a| a.iter().all(|s| s.is_string()
                || fields(s, &["name", "kind", "line", "scope"]) && text(&s["name"])
                    && s.get("kind").is_none_or(text) && s.get("line").is_none_or(line) && s.get("scope").is_none_or(Value::is_string))))
            && v.get("refs").is_none_or(|r| r.as_array().is_some_and(|a| a.iter().all(|edge|
                fields(edge, &["target", "alternatives", "kind", "line", "strength"]) && text(&edge["target"]) && text(&edge["kind"])
                    && edge.get("alternatives").is_none_or(|v| v.as_array().is_some_and(|a| a.iter().all(text)))
                    && edge.get("line").is_none_or(line) && edge.get("strength").is_none_or(|s| matches!(s.as_str(), Some("formal" | "informal"))))))
    }
}
pub fn entries(point: Point, mut result: Value) -> Result<Vec<Value>> {
    let key = if point == Point::Check { "findings" } else { "items" };
    if !fields(&result, &[key]) { return Err(invalid_reply()); }
    let rows = result.get_mut(key).and_then(Value::as_array_mut)
        .filter(|rows| rows.iter().all(|row| valid_entry(point, row)))
        .ok_or_else(invalid_reply)?;
    Ok(std::mem::take(rows))
}

fn denied(message: impl Into<String>) -> Fault { Fault(StatusCode::FORBIDDEN, "not_authorized", message.into()) }
fn invalid(message: impl Into<String>) -> Fault { Fault(StatusCode::BAD_REQUEST, "bad_request", message.into()) }
fn grant_error(e: anyhow::Error) -> Fault {
    if matches!(e.downcast_ref::<DomainError>(), Some(DomainError::WriteConflict(_) | DomainError::Conflict(_))) { denied(&e.to_string()) } else { classify(e) }
}
pub fn exit_code(e: &anyhow::Error) -> u8 {
    match e.downcast_ref::<Fault>().map(|f| f.0) {
        Some(StatusCode::FORBIDDEN) => 3,
        Some(StatusCode::CONFLICT) => 4,
        Some(s) if s.is_server_error() => 5,
        _ if matches!(e.downcast_ref::<DomainError>(), Some(DomainError::Conflict(_) | DomainError::WriteConflict(_) | DomainError::SourceChanged(_))) => 4,
        _ => 2,
    }
}

pub struct Prepared { root: PathBuf, registry: Registry, resolved: PointProgram, state: PathBuf, source: Option<PathBuf>, locale: repograph_core::i18n::Locale }

pub struct Output<T> { pub results: Vec<T>, pub ignored_optional_capabilities: CapabilitySet, pub stage: TempDir }

#[derive(Serialize)]
struct Request<'a> { id: u64, method: &'a str, params: Value }
#[derive(Deserialize)]
struct Envelope { id: u64, ok: bool, result: Option<Value>, error: Option<WorkerError> }
#[derive(Deserialize)]
struct WorkerError { code: String, #[serde(default)] message: Option<String> }

fn worker_fault(e: WorkerError) -> Fault {
    let (status, code, fallback) = match e.code.as_str() {
        "tool_missing" => (StatusCode::UNPROCESSABLE_ENTITY, "tool_missing", repograph_core::tr!("server.message_166")),
        "invalid_source" => (StatusCode::UNPROCESSABLE_ENTITY, "invalid_source", repograph_core::tr!("server.message_167")),
        "quota_exceeded" => (StatusCode::PAYLOAD_TOO_LARGE, "quota_exceeded", repograph_core::tr!("server.message_168")),
        "upstream_unavailable" => (StatusCode::BAD_GATEWAY, "upstream_unavailable", repograph_core::tr!("server.message_169")),
        "unsupported_input" => (StatusCode::UNPROCESSABLE_ENTITY, "unsupported_input", repograph_core::tr!("server.message_170")),
        _ => return malformed(),
    };
    let message = e.message.map(|m| m.trim().to_owned()).filter(|m| !m.is_empty() && m.chars().count() <= 200 && !m.chars().any(char::is_control));
    Fault(status, code, message.unwrap_or_else(|| fallback.into()))
}
#[derive(Deserialize)]
struct Hello { protocol_version: u16, capabilities: CapabilitySet, #[serde(default)] ignored_optional_capabilities: CapabilitySet }

async fn exchange(p: &mut Process, id: u64, method: &str, params: Value, limit: u64) -> Result<Value> {
    let reply = p.line(&Request { id, method, params }, limit, id == 1, |r: &Envelope| id == 1 || r.id >= id).await?;
    if reply.id != id { return Err(malformed().into()); }
    match (reply.ok, reply.result, reply.error) {
        (true, Some(result), None) if result.is_object() => Ok(result),
        (false, None, Some(e)) if id == 1 && e.code == "unsupported_capability" => Err(invalid(repograph_core::tr!("server.message_171")).into()),
        (false, None, Some(e)) if id > 1 => Err(worker_fault(e).into()),
        _ => Err(malformed().into()),
    }
}

impl Prepared {
    pub fn resolve(root: &Path, id: &str, point: Point, host: &CapabilitySet) -> Result<Self> {
        let locale = repograph_core::i18n::current();
        point.ensure_runnable()?;
        if point.lifecycle() == Lifecycle::WarmSession { return Err(invalid(repograph_core::tr!("server.message_172")).into()); }
        let root = root.canonicalize()?;
        let registry = Registry::for_project(&root)?;
        let resolved = registry.resolve_point(id, point, host).map_err(grant_error)?;
        #[cfg(not(target_os = "linux"))]
        super::process::require_bundle(&resolved.program)?;
        #[cfg(target_os = "linux")]
        resolved.program.package.as_ref().ok_or_else(|| invalid(repograph_core::tr!("server.message_173")))?;
        let state = registry.runtime_dir(id);
        ensure_outside(&root, &state).map_err(|_| storage())?;
        Ok(Self { root, registry, resolved, state, source: None, locale })
    }
    pub(crate) fn with_locale(mut self, locale: repograph_core::i18n::Locale) -> Self { self.locale = locale; self }
    pub fn into_grant(self) -> Grant { Grant::new(self.root, self.registry, self.resolved.program) }
    pub fn with_source(mut self, source: PathBuf) -> Result<Self> {
        ensure_outside(&self.root, &source).map_err(|_| invalid(repograph_core::tr!("server.message_174")))?;
        self.source = Some(source);
        Ok(self)
    }
    pub fn manifest(&self) -> &Manifest { self.resolved.manifest.as_deref().expect("installed package") }
    pub(crate) fn revision(&self) -> &str { &self.resolved.program.revision }
    pub fn point(&self) -> Point { self.resolved.point }
    pub fn missing_exec(&self) -> &[String] { &self.resolved.missing_exec }
    pub fn reset_breaker(&self) -> Result<()> { Ok(breaker::update(&self.state, Event::Reset)?) }
    fn permits(&self, kind: PermissionKind, target: &str) -> bool { self.manifest().permissions.iter().any(|p| p.kind == kind && p.technical_target() == Some(target)) }
    fn stage_write(&self) -> bool { self.permits(PermissionKind::StageWrite, "staged_patches") }
    pub fn require_project_read(&self) -> Result<()> {
        if !self.permits(PermissionKind::Read, "project_readonly") { return Err(denied(repograph_core::tr!("server.message_165")).into()); }
        Ok(())
    }
    fn grant(&self) -> Result<()> {
        if !self.registry.permits(&self.resolved.program)? { return Err(denied(&stopped().2).into()); }
        Ok(())
    }
    pub async fn run<T>(&self, method: &str, requests: Vec<Value>, cancel: CancellationToken, decode: impl Fn(Value, &Path) -> Result<T>) -> Result<Output<T>> {
        let point = self.point();
        let lifecycle = point.lifecycle();
        let methods: &[&str] = match point {
            Point::Judge => &["describe", "rehome"], Point::Extractor => &["extract_batch"], Point::Previewer => &["render_preview"], Point::Panel => &["inspect_target"], Point::Check => &["run_checks"], Point::FileAction => &["plan_action"], Point::Importer => &["stage_import"], Point::Workbench | Point::Assistant => unreachable!(),
        };
        if !methods.contains(&method) || requests.is_empty() || (lifecycle == Lifecycle::OneShot && requests.len() != 1) { return Err(invalid(repograph_core::tr!("server.message_175")).into()); }
        if matches!(point, Point::FileAction | Point::Importer) && !self.stage_write() { return Err(denied(repograph_core::tr!("server.message_176")).into()); }
        self.grant()?;
        breaker::update(&self.state, Event::Admit)?;
        let stage = tempfile::Builder::new().prefix("stage-").tempdir_in(&self.state).map_err(|_| storage())?;
        let limit = match point { Point::Judge | Point::Panel => 1, Point::Previewer | Point::FileAction => 2, _ => 4 } * 1024 * 1024;
        let work = async {
            let mut child = sandbox::start(self, stage.path(), cancel.clone())?.with_locale(self.locale);
            let m = self.manifest();
            let hello = exchange(&mut child, 1, "handshake", json!({"protocol_version":1,"required_capabilities":m.required_capabilities,"optional_capabilities":m.optional_capabilities}), limit).await?;
            let hello: Hello = serde_json::from_value(hello).map_err(|_| malformed())?;
            if hello.protocol_version != 1 || !hello.ignored_optional_capabilities.is_subset(&m.optional_capabilities) || !hello.ignored_optional_capabilities.is_disjoint(&m.required_capabilities) { return Err(malformed().into()); }
            if let Some(missing) = m.required_capabilities.difference(&hello.capabilities).next() { return Err(invalid(&repograph_core::tr!("server.message_177", missing = format!("{missing:?}"))).into()); }
            let mut ignored = self.resolved.capabilities.ignored_optional.clone();
            ignored.extend(m.optional_capabilities.difference(&hello.capabilities).cloned());
            ignored.extend(hello.ignored_optional_capabilities);
            let mut results = Vec::with_capacity(requests.len());
            for (index, mut params) in requests.into_iter().enumerate() {
                let obj = params.as_object_mut().ok_or_else(|| invalid(repograph_core::tr!("server.message_178")))?;
                obj.insert("source".into(), json!(FileSource::WorktreeFile));
                obj.remove("stage_dir");
                if self.stage_write() { obj.insert("stage_dir".into(), json!(stage.path())); }
                results.push(exchange(&mut child, index as u64 + 2, method, params, limit).await?);
            }
            child.finish().await?;
            self.grant()?;
            let results = results.into_iter().map(|value| decode(value, stage.path())).collect::<Result<_>>()?;
            Ok((results, ignored))
        };
        let watch = async { loop { tokio::time::sleep(Duration::from_millis(250)).await; self.grant()?; } };
        let result: Result<_> = tokio::select! {
            biased;
            _ = cancel.cancelled() => Err(denied(repograph_core::tr!("server.message_149")).into()),
            r = watch => r,
            r = tokio::time::timeout(Duration::from_millis(self.resolved.program.timeout_ms), work) => r.unwrap_or_else(|_| Err(timed_out().into())),
        };
        match &result {
            Ok(_) => breaker::update(&self.state, Event::Success)?,
            Err(e) if exit_code(e) == 5 => breaker::update(&self.state, Event::Failure)?,
            _ => (),
        }
        let (results, ignored_optional_capabilities) = result?;
        Ok(Output { results, ignored_optional_capabilities, stage })
    }
}
