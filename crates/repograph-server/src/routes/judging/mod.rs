mod batch;
mod drafts;
mod disputes;
pub(crate) use batch::{batch, cancel, resume, start_batch};
pub(crate) use disputes::{disputes, resolve};
use super::catalog::body;
use crate::{error::{Fault, bad, classify, json_response, ok}, plugins::{Action, Lease}, state::{App, Generation}, topics::{private_dir, private_file, project_dir}};
use anyhow::Result;
use axum::{body::Bytes, extract::{Path, State}, http::StatusCode, response::{IntoResponse, Response}};
use repograph_core::{api::{CatalogFile, Scope}, error::conflict, scan::ContentHash, thumbs::Thumbnail};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::HashMap, fs, path::{Path as FsPath, PathBuf}, sync::Mutex, time::{Duration, Instant}};
use tokio::task::AbortHandle;

#[derive(Clone, Copy, Deserialize, PartialEq, Serialize)]
#[serde(rename_all="lowercase")]
enum Work { Classify }
#[derive(Clone, Deserialize, Serialize)]
struct Request { work: Work, kinds: Vec<Scope> }
#[derive(Clone, Copy, Default, PartialEq, Serialize)]
struct Counts { assets: usize, docs: usize }
impl Counts { fn count(&mut self, kind: Scope) { match kind { Scope::Assets => self.assets += 1, Scope::Docs => self.docs += 1 } } }
#[derive(Clone, Deserialize, Serialize)]
struct Paid { label: String, max_usd: f64, max_usd_per_call: f64 }
#[derive(Clone, Deserialize, Serialize)]
struct Estimate { free_models: Vec<String>, paid: Option<Paid> }
#[derive(Clone)]
struct Plan { request: Request, counts: Counts, bootstrap: Vec<Scope>, draft_per_call: f64, plugin: String, revision: String, estimate: Estimate, expires: Instant }
#[derive(Deserialize)]
struct Start { token: String, allow_paid: bool }
#[derive(Clone, Deserialize, Serialize)]
struct Item { kind: Scope, path: String }
#[derive(Clone, Deserialize, Serialize)]
struct Answer { category: Option<String>, confidence: f64, model: String, reason: String }
#[derive(Default)]
struct JobsInner {
    reserved: f64, plans: HashMap<String, Plan>, batch: Option<batch::Progress>, task: Option<AbortHandle>, owner: std::sync::Weak<fs::File>,
}
pub(crate) struct Jobs { dir: PathBuf, inner: Mutex<JobsInner> }
impl JobsInner {
    fn take_token(&mut self, token: &str) -> Result<()> {
        if self.plans.remove(token).is_none_or(|p|p.expires <= Instant::now()) {return Err(conflict(repograph_core::tr!("server.message_192")));}
        Ok(())
    }
}
impl Jobs {
    pub(crate) fn new(root: &FsPath) -> Result<Self> {
        let dir = project_dir(root, "judge")?;
        let batch = batch::restore(&dir)?;
        Ok(Self { dir, inner: Mutex::new(JobsInner {batch, ..Default::default()}) })
    }
    fn claim(&self, jobs: &mut JobsInner) -> Result<std::sync::Arc<fs::File>> {
        if let Some(lock) = jobs.owner.upgrade() { return Ok(lock); }
        private_dir(&self.dir)?;
        let file = fs::File::open(&self.dir)?;
        file.try_lock().map_err(|_|conflict(repograph_core::tr!("server.message_193")))?;
        let file = std::sync::Arc::new(file);
        jobs.owner = std::sync::Arc::downgrade(&file);
        Ok(file)
    }
    fn lock(&self) -> std::sync::MutexGuard<'_, JobsInner> { self.inner.lock().expect("judging") }
    pub(crate) fn stop(&self) {
        let mut jobs = self.lock();
        if let Some(h) = jobs.task.take() { h.abort(); }
    }
}
fn unavailable() -> anyhow::Error { Fault(StatusCode::NOT_IMPLEMENTED, "unavailable", repograph_core::tr!("server.message_194").into()).into() }
fn writable(app: &App) -> Result<()> {
    if !app.catalog_writable() { return Err(Fault(StatusCode::FORBIDDEN,"read_only",repograph_core::tr!("server.message_195").into()).into()); } Ok(())
}
fn response(r: Result<Response>) -> Response { r.unwrap_or_else(|e| classify(e).into_response()) }
fn id() -> String { uuid::Uuid::new_v4().simple().to_string() }
fn now() -> String { chrono::Utc::now().to_rfc3339() }
fn save<T: Serialize>(path: &FsPath, value: &T) -> Result<()> { private_file(path, &serde_json::to_vec(value)?) }
fn load<T: serde::de::DeserializeOwned>(path: &FsPath) -> Result<T> { Ok(serde_json::from_reader(fs::File::open(path)?)?) }
fn guide(i: &Generation) -> Option<&str> { i.repo.settings.guide.as_deref().map(|s| &s[..s.floor_char_boundary(8192.min(s.len()))]) }
fn thumb(app: &App, i: &Generation, path: &str) -> Option<PathBuf> {
    let f = i.repo.file(path)?;
    if f.private_key || !i.repo.unchanged(f) { return None; }
    if let Some(path) = repograph_core::thumbs::cache::cached_preview(&app.0.cache_dir,f,640) { return Some(path); }
    match app.0.thumbs.get(&i.repo, &app.0.cache_dir, path, 640).ok()? { Thumbnail::Cached(p) => Some(p), _ => None }
}
fn title<'a>(i: &'a Generation, path: &'a str) -> &'a str { i.docs.title(path).unwrap_or_else(|| repograph_core::paths::name(path)) }
fn excerpt(i: &Generation, path: &str, limit: usize) -> Option<String> {
    Some(i.docs.get(path)?.text_prefix(limit * 4)?.chars().take(limit).collect())
}
fn collect(i: &Generation, c: &CatalogFile, req: &Request, mut emit: impl FnMut(Scope, &str)) -> Counts {
    let mut counts = Counts::default();
    for (f, kind, class) in i.judge_population(c) {
        if req.kinds.contains(&kind) && class.category.is_none() && class.suggestion.is_none() { counts.count(kind); emit(kind, &f.path); }
    }
    counts
}
fn bare(i: &Generation, kinds: &[Scope]) -> Vec<Scope> {
    kinds.iter().copied().filter(|kind| i.repo.settings.config.taxonomy.nodes(*kind).is_empty()).collect()
}
const FOLDER_ALLOWANCE: usize = 4096;
fn utf16(value: &Value) -> usize { value.to_string().encode_utf16().count() }
fn item_chars(i: &Generation, req: &Request, bootstrap: &[Scope], items: &[(Scope, String)]) -> Result<Value> {
    let mut out = serde_json::Map::new();
    for &kind in &req.kinds {
        let paths = items.iter().filter(|(k, _)| *k == kind).map(|(_, p)| p.as_str());
        let base = utf16(&json!({"guide": guide(i), "categories": batch::categories(i, kind), "evidence": {}})) + if bootstrap.contains(&kind) { FOLDER_ALLOWANCE } else { 0 };
        let size = base + paths.map(|p| utf16(&json!({"path": p, "title": title(i, p), "excerpt": if kind == Scope::Docs { excerpt(i, p, 1500) } else { None }}))).max().unwrap_or(0);
        if let Value::String(name) = serde_json::to_value(kind)? { out.insert(name, json!(size)); }
    }
    Ok(Value::Object(out))
}
fn valid(e: &Estimate) -> bool {
    e.free_models.iter().all(|s| !s.trim().is_empty()) && e.paid.as_ref().is_none_or(|p| !p.label.trim().is_empty() && p.max_usd.is_finite() && p.max_usd >= 0.0 && p.max_usd_per_call.is_finite() && p.max_usd_per_call >= 0.0)
}
fn combine(mut classify: Estimate, folders: Vec<Estimate>) -> (Estimate, f64) {
    let mut per_call = 0.0_f64;
    for e in folders {
        for model in e.free_models { if !classify.free_models.contains(&model) { classify.free_models.push(model); } }
        if let Some(p) = e.paid {
            per_call = per_call.max(p.max_usd_per_call);
            classify.paid = Some(match classify.paid.take() {
                Some(mut c) => {
                    for label in p.label.split('、') { if !c.label.split('、').any(|l| l == label) { c.label = format!("{}、{label}", c.label); } }
                    c.max_usd += p.max_usd; c
                }
                None => Paid { label: p.label, max_usd: p.max_usd, max_usd_per_call: 0.0 },
            });
        }
    }
    (classify, per_call)
}
pub(crate) async fn plan(State(app): State<App>, b: Bytes) -> Response {
    response(async {
        writable(&app)?;
        let req: Request = body(&b)?;
        if req.kinds.is_empty() || req.kinds.len() > 2 || req.kinds.len() == 2 && req.kinds[0] == req.kinds[1] { return Err(bad(repograph_core::tr!("server.message_196"))); }
        let (plugin, _) = app.0.judge.for_command(&app.0.plugins.registry, "classify")?.ok_or_else(unavailable)?;
        let lease = app.0.plugins.lease(plugin.clone()).await?;
        let (mut has_estimate, mut has_folders) = (false, false);
        app.0.plugins.registry.visit_packages(|m,revision,enabled| {
            if enabled && m.id == plugin && revision.to_string() == lease.program.revision {
                for e in m.extensions.iter().filter(|e| e.point == repograph_core::plugins::Point::Judge) {
                    has_estimate |= e.commands.iter().any(|s|s == "estimate");
                    has_folders |= e.commands.iter().any(|s|s == "draft_taxonomy");
                }
            }
        })?;
        if !has_estimate || !lease.program.reads_items { return Err(unavailable()); }
        let i = app.index().await?;
        let bootstrap = bare(&i, &req.kinds);
        if !bootstrap.is_empty() && !has_folders { return Err(bad(repograph_core::tr!("server.message_197"))); }
        let (counts, chars, folders) = { let app = app.clone(); let req = req.clone(); let bootstrap = bootstrap.clone(); tokio::task::spawn_blocking(move || -> Result<_> {
            let mut items = Vec::new();
            let counts = collect(&i, &app.catalog(&i)?.read()?.1, &req, |kind, path| items.push((kind, path.to_owned())));
            let folders: Vec<_> = bootstrap.iter().map(|&kind| (kind, drafts::chars(&app, &i, kind))).collect();
            Ok((counts, item_chars(&i, &req, &bootstrap, &items)?, folders))
        }).await?? };
        let input = json!({"work":"classify","assets":counts.assets,"docs":counts.docs,"lanes":1,"item_chars":chars});
        let estimate = lease.call::<Estimate>(Action::Estimate, &serde_json::to_vec(&input)?, valid).await?;
        let mut drafts = Vec::new();
        for (kind, (samples, size)) in folders {
            if samples == 0 { return Err(bad(repograph_core::tr!("server.message_188"))); }
            let mut sizes = serde_json::Map::new();
            if let Value::String(name) = serde_json::to_value(kind)? { sizes.insert(name, json!(size)); }
            let input = json!({"work":"draft","assets":if kind == Scope::Assets {samples} else {0},"docs":if kind == Scope::Docs {samples} else {0},"lanes":1,"item_chars":sizes});
            drafts.push(lease.call::<Estimate>(Action::Estimate, &serde_json::to_vec(&input)?, valid).await?);
        }
        let (estimate, draft_per_call) = combine(estimate, drafts);
        let token = id();
        let out = ok(&json!({"token":token,"work":req.work,"kinds":req.kinds,"bootstrap":bootstrap,"items":counts,"free_models":estimate.free_models,"paid":estimate.paid.as_ref().map(|p|json!({"label":p.label,"max_usd":p.max_usd}))}));
        let mut jobs = app.0.judging.lock();
        jobs.plans.retain(|_,p| p.expires > Instant::now());
        jobs.plans.insert(token, Plan { request:req, counts, bootstrap, draft_per_call, estimate, plugin, revision:lease.program.revision.clone(), expires:Instant::now() + Duration::from_secs(600) });
        Ok(out)
    }.await)
}
fn consume(app: &App, i: &Generation, start: &Start) -> Result<(Plan, Vec<Item>)> {
    writable(app)?;
    let stale = || conflict(repograph_core::tr!("server.message_198"));
    let plan = app.0.judging.lock().plans.get(&start.token).cloned().ok_or_else(stale)?;
    if plan.expires <= Instant::now() || start.allow_paid && plan.estimate.paid.is_none() || bare(i, &plan.request.kinds) != plan.bootstrap { return Err(stale()); }
    let mut items = Vec::new();
    let counts = collect(i, &app.catalog(i)?.read()?.1, &plan.request, |kind,path| items.push(Item {kind,path:path.into()}));
    if plan.counts != counts { return Err(stale()); }
    let program = app.0.plugins.registry.resolve(&plan.plugin)?;
    if program.revision != plan.revision || !program.reads_items { return Err(stale()); }
    Ok((plan, items))
}
async fn lease(app: &App, plugin: &str, revision: &str) -> Result<Lease> {
    let lease = app.0.plugins.lease(plugin.into()).await?;
    if lease.program.revision != revision || !lease.program.reads_items { return Err(conflict(repograph_core::tr!("server.message_199"))); }
    Ok(lease)
}

#[cfg(test)]
#[test]
fn folder_costs_add_to_the_batch_cap() {
    let e = |free: &[&str], paid: Option<(&str, f64, f64)>| Estimate { free_models: free.iter().map(|s| s.to_string()).collect(), paid: paid.map(|(l, m, c)| Paid { label: l.into(), max_usd: m, max_usd_per_call: c }) };
    let (out, per_call) = combine(e(&["a"], Some(("x", 0.5, 0.01))), vec![e(&["b"], Some(("x、y", 0.03, 0.03)))]);
    assert_eq!(out.free_models, ["a", "b"]);
    let paid = out.paid.unwrap();
    assert_eq!((paid.label.as_str(), paid.max_usd, paid.max_usd_per_call, per_call), ("x、y", 0.53, 0.01, 0.03));
    let (out, per_call) = combine(e(&[], None), vec![e(&[], Some(("z", 0.03, 0.03)))]);
    let paid = out.paid.unwrap();
    assert_eq!((paid.label.as_str(), paid.max_usd, paid.max_usd_per_call, per_call), ("z", 0.03, 0.0, 0.03));
}
