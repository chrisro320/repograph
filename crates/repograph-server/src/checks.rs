use crate::{error::classify, plugins::{Host, runtime::{self, CancellationToken, Prepared}}, state::Generation};
use anyhow::Result;
use repograph_core::plugins::{PluginInfo, Point, Registry};
use serde::Serialize;
use serde_json::{Value, json};
use std::{collections::BTreeMap, path::PathBuf, sync::{Arc, Mutex, atomic::{AtomicU64, Ordering}}};

static FINISHED: AtomicU64 = AtomicU64::new(0);
pub(crate) fn finished() -> u64 { FINISHED.load(Ordering::Relaxed) }

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
enum State { Running, Ready, Error }

#[derive(Clone, Serialize)]
pub(crate) struct PluginCheck {
    id: String,
    name: String,
    state: State,
    findings: Arc<[Value]>,
    error: Option<String>,
    missing_tools: Arc<[String]>,
    #[serde(skip)]
    revision: String,
    #[serde(skip)]
    locale: repograph_core::i18n::Locale,
    #[serde(skip)]
    cancel: CancellationToken,
}

#[derive(Default)]
pub(crate) struct Checks { cancel: CancellationToken, runs: Mutex<BTreeMap<String, PluginCheck>> }

pub(crate) fn enabled(registry: &Registry, point: Point) -> Result<Vec<PluginInfo>> {
    let (list, _) = registry.list(&[])?;
    Ok(list.into_iter().filter(|p| p.enabled && p.extensions.iter().any(|e| e.point == point)).collect())
}

impl Checks {
    pub(crate) fn cancel(&self) { self.cancel.cancel(); }
    pub(crate) fn running(&self) -> bool { self.runs.lock().expect("plugin checks").values().any(|r| r.state == State::Running) }
    pub(crate) fn poll(self: &Arc<Self>, host: &Host, generation: &Generation) -> Result<Vec<PluginCheck>> {
        let locale = repograph_core::i18n::current();
        let plugins = enabled(&host.registry, Point::Check)?;
        let mut runs = self.runs.lock().expect("plugin checks");
        runs.retain(|id, run| {
            let current = run.locale == locale && plugins.iter().any(|p| &p.id == id && p.revision == run.revision);
            if !current { run.cancel.cancel(); }
            current
        });
        let mut scope: Option<Arc<[String]>> = None;
        for plugin in plugins {
            if runs.contains_key(&plugin.id) { continue; }
            let paths = scope.get_or_insert_with(|| generation.repo.files.iter()
                .filter(|f| !f.is_linked() && !f.noise && !generation.repo.settings.is_metadata(&f.path))
                .map(|f| f.path.to_string()).collect()).clone();
            let cancel = self.cancel.child_token();
            runs.insert(plugin.id.clone(), PluginCheck {
                id: plugin.id.clone(), name: plugin.name, state: State::Running, findings: Arc::from([]), error: None,
                missing_tools: Arc::from([]), revision: plugin.revision.clone(), locale, cancel: cancel.clone(),
            });
            tokio::spawn(self.clone().execute(host.root.clone(), plugin.id, plugin.revision, paths, cancel, locale));
        }
        Ok(runs.values().cloned().collect())
    }
    async fn execute(self: Arc<Self>, root: PathBuf, id: String, revision: String, paths: Arc<[String]>, cancel: CancellationToken, locale: repograph_core::i18n::Locale) {
        let result = check(root, id.clone(), paths, cancel.clone(), locale).await;
        if cancel.is_cancelled() { return; }
        let mut runs = self.runs.lock().expect("plugin checks");
        let Some(entry) = runs.get_mut(&id).filter(|r| r.revision == revision && r.locale == locale) else { return };
        match result {
            Ok((findings, missing)) => {
                entry.state = State::Ready;
                entry.findings = findings.into();
                entry.missing_tools = missing.into();
            }
            Err(e) => {
                entry.state = State::Error;
                entry.error = Some(classify(e).2);
            }
        }
        FINISHED.fetch_add(1, Ordering::Relaxed);
    }
}

async fn check(root: PathBuf, id: String, paths: Arc<[String]>, cancel: CancellationToken, locale: repograph_core::i18n::Locale) -> Result<(Vec<Value>, Vec<String>)> {
    let prepared = tokio::task::spawn_blocking(move || -> Result<Prepared> {
        let prepared = Prepared::resolve(&root, &id, Point::Check, &runtime::capabilities())?.with_locale(locale);
        prepared.require_project_read()?;
        Ok(prepared)
    }).await??;
    let missing = prepared.missing_exec().to_vec();
    if paths.is_empty() { return Ok((Vec::new(), missing)); }
    let requests = paths.chunks(128).map(|batch| json!({"scope_paths":batch})).collect();
    let output = prepared.run("run_checks", requests, cancel, |result, _| runtime::entries(Point::Check, result)).await?;
    Ok((output.results.into_iter().flatten().collect(), missing))
}
