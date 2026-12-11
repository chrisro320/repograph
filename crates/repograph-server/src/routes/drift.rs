use super::{catalog::{body, expected}, query::Params, run, with_unit_refresh};
use crate::{error::{Fault, ok}, state::App};
use axum::{body::Bytes, extract::{Query, State}, http::{HeaderMap, StatusCode}, response::Response};
use repograph_core::{api::{Change, DocMetaPatch, JobState, WriteResult}, cleanup::{TxEngine, TxKind, TxOperation}, drift::{self, DriftReport}, error::conflict, index::Index};
use serde::Deserialize;
use serde_json::json;
use std::{sync::{Arc, Mutex, Weak, atomic::{AtomicBool, Ordering}}, time::Duration};
use tokio::sync::Notify;

struct Request { index: Index, cancel: Arc<AtomicBool> }
#[derive(Default)]
struct Slot { current: Option<Request>, report: Option<Arc<DriftReport>>, started: bool }
#[derive(Default)]
pub(crate) struct Job { slot: Mutex<Slot>, wake: Arc<Notify> }
impl Job {
    pub(crate) fn start(self: &Arc<Self>, index: &Index) {
        let mut slot = self.slot.lock().unwrap();
        if let Some(previous) = slot.current.take() { previous.cancel.store(true, Ordering::Relaxed); }
        slot.current = Some(Request { index: index.clone(), cancel: Arc::default() });
        slot.report = Some(Arc::new(DriftReport::empty(JobState::Pending,index.repo.git_available)));
        if !slot.started {
            slot.started = true;
            tokio::spawn(worker(Arc::downgrade(self),self.wake.clone()));
        } else { self.wake.notify_one(); }
    }
    pub(crate) fn stop(&self) {
        if let Some(work) = self.slot.lock().unwrap().current.take() { work.cancel.store(true, Ordering::Relaxed); }
        self.wake.notify_one();
    }
    pub(crate) fn latest(&self) -> Arc<DriftReport> { self.slot.lock().unwrap().report.clone().unwrap_or_else(|| Arc::new(DriftReport::empty(JobState::Pending,false))) }
}
async fn read_head(repo: Arc<repograph_core::scan::Repo>) -> Option<String> {
    tokio::task::spawn_blocking(move || drift::head(&repo.root)).await.ok().and_then(Result::ok).flatten()
}
async fn worker(owner: Weak<Job>, wake: Arc<Notify>) {
    let mut finished = None;
    let mut head = None;
    let mut cache = drift::DriftCache::default();
    loop {
        let Some(job) = owner.upgrade() else { return; };
        let Some((index, cancel)) = job.slot.lock().unwrap().current.as_ref().map(|r| (r.index.clone(), r.cancel.clone())) else { return; };
        drop(job);
        let git = index.repo.git_available;
        let same = finished.as_ref().is_some_and(|c| Arc::ptr_eq(c,&cancel));
        if same { tokio::select! { _ = wake.notified() => {continue}, _ = tokio::time::sleep(Duration::from_secs(3)) => {} } }
        if same && !git { continue; }
        let repo = index.repo.clone();
        let next = if git { read_head(repo.clone()).await } else { None };
        if same && next == head { continue; }
        let Some(job) = owner.upgrade() else { return; };
        {
            let mut slot = job.slot.lock().unwrap();
            if cancel.load(Ordering::Relaxed) { continue; }
            slot.report = Some(Arc::new(DriftReport::empty(JobState::Running,git)));
        }
        head = next;
        let token = cancel.clone();
        let mut task = tokio::task::spawn_blocking(move || {
            let result = cache.refresh(&index, &token);
            (cache, result)
        });
        let result = loop {
            tokio::select! {
                result = &mut task => break result,
                _ = tokio::time::sleep(Duration::from_secs(3)), if git && !cancel.load(Ordering::Relaxed) => {
                    if read_head(repo.clone()).await != head {
                        let mut slot = job.slot.lock().unwrap();
                        if let Some(r) = slot.current.as_mut().filter(|r| Arc::ptr_eq(&r.cancel,&cancel)) {
                            cancel.store(true,Ordering::Relaxed);
                            r.cancel = Arc::default();
                            slot.report = Some(Arc::new(DriftReport::empty(JobState::Pending,git)));
                        }
                    }
                }
            }
        };
        let report = match result {
            Ok((updated, report)) => { cache = updated; report.ok() }
            Err(_) => { cache = drift::DriftCache::default(); None }
        };
        let mut slot = job.slot.lock().unwrap();
        if !cancel.load(Ordering::Relaxed) {
            slot.report = Some(report.unwrap_or_else(|| Arc::new(DriftReport::empty(JobState::Error, git))));
            finished = Some(cancel);
        }
    }
}
pub(crate) async fn get(State(app): State<App>, Query(q): Query<Params>) -> Response {
    run(app,move |app,i| {
        let report = app.0.drift.latest();
        Ok(ok(&report.visible(&app.catalog(i)?.read()?.1,q.get("path"))))
    }).await
}
fn writable(app: &App) -> anyhow::Result<()> {
    if app.0.read_only { Err(Fault(StatusCode::FORBIDDEN,"read_only",repograph_core::tr!("server.message_073").into()).into()) } else { Ok(()) }
}
#[derive(Deserialize)]
struct Dismiss { path: String, basis: String, dismissed: bool }
pub(crate) async fn dismiss(State(app): State<App>, h: HeaderMap, b: Bytes) -> Response {
    run(app,move |app,i| {
        writable(app)?;
        let Dismiss { path, basis, dismissed } = body(&b)?;
        if dismissed && !app.0.drift.latest().docs.iter().any(|d| d.path == path && d.basis == basis) { return Err(conflict(repograph_core::tr!("server.message_074"))); }
        let patch = DocMetaPatch { drift_ack: Change::Set(dismissed.then_some(basis)), ..Default::default() };
        let (revision, ()) = app.catalog(i)?.patch(expected(&h)?, |c| c.patch_doc(&i.repo,&path,&patch).map(|e| e.map(|_| ())))?;
        Ok(ok(&WriteResult { revision, item:json!({"path":path}) }))
    }).await
}
#[derive(Deserialize)]
struct Rewrite { path:String, sha256:String, old_path:String, new_path:String }
pub(crate) async fn rewrite(State(app): State<App>, b: Bytes) -> Response {
    with_unit_refresh(app,move |app,i| {
        writable(app)?;
        let Rewrite {path,sha256,old_path,new_path} = body(&b)?;
        let text = drift::rewrite(i,&path,&sha256,&old_path,&new_path)?;
        repograph_core::thumbs::cache::ensure_outside(&i.repo.root,&app.0.cache_dir)?;
        std::fs::create_dir_all(&app.0.cache_dir)?;
        let stage = tempfile::tempdir_in(&app.0.cache_dir)?;
        std::fs::write(stage.path().join("edited"),text)?;
        let op = TxOperation {op:TxKind::Replace,target_path:path,expected_from_sha:Some(sha256),staged_file:Some("edited".into()),sidecars:Vec::new(),derived_from:None};
        let label = "server.drift.rewrite_label";
        let batch_id = TxEngine::new(&i.repo.root,app.0.read_only).commit(stage.path(),&[op],&i.repo.settings,label)?;
        Ok((ok(&json!({"batch_id":batch_id,"files":1,"label":repograph_core::tr!("server.drift.rewrite_label")})),true))
    }).await
}
