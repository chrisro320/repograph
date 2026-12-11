#[cfg(target_os = "linux")]
pub(crate) mod network;
mod process;
mod protocol;
pub mod runtime;
pub(crate) use process::{Action, Process};
pub(crate) use protocol::*;
use crate::error::{Fault, classify};
use axum::http::StatusCode;
use repograph_core::plugins::{Manifest, Point, Program, Registry, bundled_packages_for};
use serde::{Serialize, de::DeserializeOwned};
use std::{collections::BTreeMap, path::{Path, PathBuf}, sync::{Arc, Mutex}};
use tokio_util::sync::CancellationToken;

#[derive(Clone, Serialize)]
pub(crate) struct LastResult { ok: bool, at: String, message: String, fix: Option<&'static str> }
#[derive(Default)]
struct Activity { cancel: CancellationToken, last: Option<(String, LastResult)> }
pub(crate) struct Host { pub registry: Registry, pub root: PathBuf, pub bundled: Vec<(PathBuf, Manifest)>, activity: Mutex<BTreeMap<String, Activity>> }
pub(crate) struct Lease {
    pub program: Arc<Program>,
    pub point: Point,
    pub cancel: CancellationToken,
    pub(crate) locale: repograph_core::i18n::Locale,
    host: Arc<Host>,
    monitor: tokio::task::JoinHandle<()>,
}
pub(super) fn stopped() -> Fault { Fault(StatusCode::CONFLICT, "conflict", repograph_core::tr!("server.message_121").into()) }
impl Host {
    pub fn new(root: &Path) -> anyhow::Result<Self> {
        let bundled = bundled_packages_for(root);
        Ok(Self { registry: Registry::for_project(root)?, root: root.to_owned(), bundled, activity: Default::default() })
    }
    pub fn changed(&self, id: &str) {
        if let Some(state) = self.activity.lock().expect("plugin activity").get_mut(id) { std::mem::take(&mut state.cancel).cancel(); }
    }
    pub fn last(&self, id: &str, revision: &str) -> Option<LastResult> {
        let mut result = self.activity.lock().expect("plugin activity").get(id)?.last.as_ref().filter(|(r, _)| r == revision).map(|(_, s)| s.clone())?;
        let locale = repograph_core::i18n::current();
        result.message = if let Some(key) = result.message.strip_prefix("@repograph-action:") {
            let action = repograph_core::i18n::text_in(locale, key, &[]);
            repograph_core::i18n::text_in(locale, "server.message_122", &[("action", action)])
        } else { crate::messages::render_message(&result.message, locale) };
        Some(result)
    }
    pub async fn lease(self: &Arc<Self>, id: String) -> Result<Lease> {
        self.resolve_lease(id, false).await
    }
    pub async fn tool_lease(self: &Arc<Self>, id: String) -> Result<Lease> {
        self.resolve_lease(id, true).await
    }
    async fn resolve_lease(self: &Arc<Self>, id: String, tools: bool) -> Result<Lease> {
        let locale = repograph_core::i18n::current();
        let host = self.clone();
        tokio::task::spawn_blocking(move || {
            let mut activity = host.activity.lock().expect("plugin activity");
            let (program, point) = if tools { host.registry.resolve_tool(&id) } else { host.registry.resolve(&id).map(|program| (program, Point::Judge)) }.map_err(classify)?;
            let program = Arc::new(program);
            let cancel = activity.entry(id).or_default().cancel.child_token();
            drop(activity);
            let monitor = tokio::spawn(watch_grant(host.clone(), program.clone(), cancel.clone()));
            Ok(Lease { program, point, cancel, locale, host, monitor })
        }).await.map_err(|_| storage())?
    }
}
async fn watch_grant(host: Arc<Host>, program: Arc<Program>, cancel: CancellationToken) {
    loop {
        tokio::select! {
            _ = cancel.cancelled() => return,
            _ = tokio::time::sleep(std::time::Duration::from_millis(250)) => (),
        }
        let (host, program) = (host.clone(), program.clone());
        let allowed = tokio::task::spawn_blocking(move || host.registry.permits(&program)).await;
        if !matches!(allowed, Ok(Ok(true))) {
            cancel.cancel();
            return;
        }
    }
}
impl Drop for Lease {
    fn drop(&mut self) { self.monitor.abort(); }
}
impl Lease {
    pub fn record<T>(&self, action: &str, result: &Result<T>) {
        let mut activity = self.host.activity.lock().expect("plugin activity");
        if self.cancel.is_cancelled() { return; }
        let (message, fix) = match result {
            Ok(_) => (format!("@repograph-action:{action}"), None),
            Err(e) => (crate::messages::store_message(&e.2), recovery(e.1)),
        };
        activity.entry(self.program.id.clone()).or_default().last = Some((self.program.revision.clone(), LastResult { ok: result.is_ok(), at: chrono::Utc::now().to_rfc3339(), message, fix }));
    }
    pub fn start(&self, action: &Action<'_>) -> Result<Process> { Process::start(&self.program, action, &self.host.root, self.cancel.clone(), self.locale) }
    pub async fn call<T: DeserializeOwned>(&self, action: Action<'_>, input: &[u8], valid: impl FnOnce(&T) -> bool) -> Result<T> {
        let result = async {
            let value = self.start(&action)?.once(input).await?;
            if !valid(&value) { return Err(malformed()); }
            Ok(value)
        }.await;
        self.record(action.label_key(), &result);
        result
    }
}

fn recovery(code: &str) -> Option<&'static str> {
    match code {
        "plugin_timeout" => Some("retry"),
        "plugin_launch_failed" | "plugin_protocol" => Some("reinstall"),
        "sandbox_unavailable" => None,
        _ => Some("settings"),
    }
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn require_bundled_install(bundles: &[(PathBuf, Manifest)], source: &Path) -> Result<()> {
    let path = source.is_absolute().then(|| source.canonicalize().ok()).flatten();
    if bundles.iter().any(|(dir, manifest)| path.as_ref() == Some(dir)
        && manifest.program.as_deref().is_some_and(|entry| process::is_first_party(&manifest.id, Path::new(entry)))) {
        Ok(())
    } else {
        Err(process::sandbox_unavailable())
    }
}
