use crate::{error::Fault, plugins::{self, Action, Capability, Description, Host, Lease}, state::{App, Inner}};
use anyhow::{Result, ensure};
use axum::http::StatusCode;
use repograph_core::{
    catalog::suggestions::{self, RehomeProposal},
    error::conflict, index::Index,
    manage::rehome::{self, RehomeInput, RehomeOrder},
    plugins::{Registry, valid_id}, thumbs::Thumbnail,
};
use serde::{Deserialize, Serialize};
use std::{fs, path::Path, sync::{Arc, Mutex, Weak}};
use tokio::task::JoinHandle;

#[derive(Default, Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum State {
    #[default]
    Idle,
    Running,
    Done,
    Error,
}
#[derive(Default, Clone, Copy, Deserialize, Serialize)]
struct Progress {
    done: usize,
    total: usize,
    suggested: usize,
}
#[derive(Default, Clone, Serialize)]
pub(crate) struct Job {
    state: State,
    target: Option<String>,
    #[serde(flatten)]
    progress: Progress,
    error: Option<String>,
}

pub(crate) struct Judge {
    selected: Option<String>,
    rerank: Mutex<tokio_util::sync::CancellationToken>,
    job: Arc<Mutex<Job>>,
    monitor: Mutex<Option<JoinHandle<()>>>,
}
impl Judge {
    pub fn new(selected: Option<&str>) -> Result<Self> {
        ensure!(selected.is_none_or(valid_id), repograph_core::tr!("server.message_019"));
        Ok(Self {
            selected: selected.map(str::to_owned),
            rerank: Default::default(),
            job: Arc::default(),
            monitor: Mutex::default(),
        })
    }
    fn select<const N: usize>(&self, registry: &Registry, commands: [&str; N]) -> Result<[Option<(String, String)>; N]> {
        let mut selected = std::array::from_fn(|_| None);
        registry.visit_packages(|m, _, enabled| {
            if !enabled || self.selected.as_ref().is_some_and(|id| id != &m.id)
                || !m.permissions.iter().any(|p| p.kind == repograph_core::plugins::PermissionKind::Read) { return; }
            let Some(entry) = m.extensions.iter().find(|e| e.point == repograph_core::plugins::Point::Judge) else {return};
            for (slot, command) in selected.iter_mut().zip(commands) {
                if slot.as_ref().is_none_or(|(id, _)| &m.id < id) && entry.commands.iter().any(|c|c == command) {
                    *slot = Some((m.id.clone(), m.name.get().to_owned()));
                }
            }
        })?;
        Ok(selected)
    }
    pub(crate) fn for_command(&self, registry: &Registry, command: &str) -> Result<Option<(String, String)>> {
        let [selected] = self.select(registry, [command])?;
        Ok(selected)
    }
    pub(crate) fn begin_rerank(&self) -> tokio_util::sync::CancellationToken {
        let mut token = self.rerank.lock().expect("rerank");
        std::mem::take(&mut *token).cancel();
        token.clone()
    }
    pub(crate) fn features(&self, registry: &Registry) -> serde_json::Value {
        let [classify, draft, rerank, estimate] = self.select(registry, ["classify", "draft_taxonomy", "rerank", "estimate"]).unwrap_or_default();
        let selected = classify.as_ref().or(draft.as_ref()).or(rerank.as_ref()).or(estimate.as_ref());
        serde_json::json!({"plugin":selected.map(|s| &s.0),"label":selected.map(|s| &s.1),"classify":classify.is_some(),"draft_taxonomy":draft.is_some(),"rerank":rerank.is_some()})
    }
    fn candidates(&self, registry: &Registry) -> Result<Vec<String>> {
        let mut ids = registry.judges()?;
        if let Some(id) = &self.selected { ids.retain(|p| p == id); }
        Ok(ids)
    }
    pub fn available(&self, registry: &Registry) -> bool {
        self.candidates(registry).is_ok_and(|ids| !ids.is_empty())
    }
    pub fn current(&self) -> Job {
        let mut job = self.job.lock().expect("judge job").clone();
        job.error = job.error.as_deref().map(|error| crate::messages::render_message(error, repograph_core::i18n::current()));
        job
    }
    pub fn start(
        &self,
        app: &App, i: &Index, input: &RehomeInput,
    ) -> Result<Job> {
        let candidates = self.candidates(&app.0.plugins.registry)?;
        if candidates.is_empty() { return Err(Fault(StatusCode::NOT_IMPLEMENTED, "bad_request", repograph_core::tr!("server.message_020").into()).into()); }
        let mut job = self.job.lock().expect("judge job");
        if job.state == State::Running {
            return Err(conflict(repograph_core::tr!("server.message_021")));
        }
        let (_, catalog) = app.read_catalog(i)?;
        let order = rehome::order(i, &catalog, input)?;
        *job = Job {
            state: State::Running,
            target: Some(order.target.id.clone()),
            progress: Progress {
                total: order.items.len(),
                ..Progress::default()
            },
            error: None,
        };
        let handle = Arc::downgrade(&app.0);
        let host = app.0.plugins.clone();
        let current = self.job.clone();
        let locale = repograph_core::i18n::current();
        *self.monitor.lock().expect("judge monitor") = Some(tokio::spawn(async move {
            let result = work(handle, host, candidates, order, &current, locale).await;
            let mut job = current.lock().expect("judge job");
            match result {
                Ok(written) => { job.state = State::Done; job.progress.suggested = written; }
                Err(e) => { job.state = State::Error; job.error = Some(crate::messages::store_message(&e.2)); }
            }
        }));
        Ok(job.clone())
    }
}
impl Drop for Judge {
    fn drop(&mut self) {
        self.begin_rerank();
        if let Some(task) = self.monitor.get_mut().expect("judge monitor").take() {
            task.abort();
        }
    }
}
fn project(handle: &Weak<Inner>) -> plugins::Result<App> {
    handle.upgrade().map(App).ok_or_else(plugins::stopped)
}
async fn work(handle: Weak<Inner>, host: Arc<Host>, candidates: Vec<String>, order: RehomeOrder, job: &Mutex<Job>, locale: repograph_core::i18n::Locale) -> plugins::Result<usize> {
    if order.items.is_empty() { return Ok(0); }
    let mut issue = None;
    for id in candidates {
        let mut lease = match host.lease(id).await { Ok(l) => l, Err(e) => { issue = Some(e); continue; } };
        lease.locale = locale;
        match lease.call::<Description>(Action::Describe, b"{}", |_| true).await {
            Ok(d) if d.capabilities.iter().any(|c| matches!(c, Capability::Rehome)) => {
                let result = judge_items(handle, &lease, order, job).await;
                lease.record("server.message_022", &result);
                return result;
            }
            Ok(_) => {
                let e = Fault(StatusCode::BAD_REQUEST, "bad_request", repograph_core::tr!("server.message_023").into());
                lease.record("server.message_022", &Err::<(), _>(Fault(e.0, e.1, e.2.clone())));
                issue = Some(e);
            }
            Err(e) => issue = Some(e),
        }
    }
    Err(issue.unwrap_or_else(plugins::stopped))
}
#[derive(Deserialize)]
#[serde(tag = "decision", rename_all = "snake_case", deny_unknown_fields)]
enum Answer { Keep, Suggest { confidence: f64, reason: String } }

fn preview(app: &App, path: &str, dest: &Path) -> plugins::Result<()> {
    let problem = || Fault(StatusCode::UNPROCESSABLE_ENTITY, "bad_request", repograph_core::tr!("server.message_024").into());
    let i = app.current_index();
    if i.repo.file(path).is_some_and(|f| f.is_linked()) { return Err(problem()); }
    match app.0.thumbs.get(&i.repo, &app.0.cache_dir, path, 640).map_err(|_| problem())? {
        Thumbnail::Cached(p) => {
            let next = dest.join("next");
            fs::hard_link(p, &next).map_err(|_| plugins::storage())?;
            fs::rename(next, dest.join("thumbnail")).map_err(|_| plugins::storage())
        }
        Thumbnail::Original(_) => Err(problem()),
    }
}
async fn judge_items(handle: Weak<Inner>, lease: &Lease, order: RehomeOrder, job: &Mutex<Job>) -> plugins::Result<usize> {
    if !lease.program.reads_items { return Err(Fault(StatusCode::BAD_REQUEST, "bad_request", repograph_core::tr!("server.message_025").into())); }
    let cache = project(&handle)?.0.cache_dir.clone();
    fs::create_dir_all(&cache).map_err(|_| plugins::storage())?;
    let input = Arc::new(tempfile::tempdir_in(cache).map_err(|_| plugins::storage())?);
    let mut process = lease.start(&Action::Rehome(input.path()))?;
    let mut proposals = Vec::new();
    for item in order.items {
        if lease.cancel.is_cancelled() { return Err(plugins::stopped()); }
        let app = project(&handle)?;
        let path = item.path.clone();
        let tmp = input.clone();
        tokio::task::spawn_blocking(move || preview(&app, &path, tmp.path())).await.map_err(|_| plugins::storage())??;
        #[derive(Serialize)]
        struct Input<'a> { target: &'a repograph_core::api::Node, note: &'a str, item: &'a rehome::OrderItem }
        let answer = process.exchange::<Answer>(&Input { target: &order.target, note: &order.note, item: &item }).await?;
        if let Answer::Suggest { confidence, reason } = answer {
            if !(0.0..=1.0).contains(&confidence) || reason.trim().is_empty() || reason.len() > 4096 { return Err(plugins::malformed()); }
            if confidence >= 0.8 { proposals.push(RehomeProposal { path: item.path, sha256: item.sha256, confidence, reason }); }
        }
        job.lock().expect("judge job").progress.done += 1;
    }
    process.finish().await?;
    let app = project(&handle)?;
    let gate = app.0.taxonomy_gate.clone().read_owned().await;
    let id = lease.program.id.clone();
    let revision = lease.program.revision.clone();
    tokio::task::spawn_blocking(move || {
        let _gate = gate;
        app.0.plugins.registry.with_grant(&id, &revision, || {
            let i = app.current_index();
            suggestions::save_rehome(&app.catalog(&i)?, &i.repo, &order.target.id, &id, &proposals)
        }).map_err(crate::error::classify)
    }).await.map_err(|_| plugins::storage())?
}
