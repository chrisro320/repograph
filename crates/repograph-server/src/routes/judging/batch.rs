use super::*;
use repograph_core::{api::{CatalogSource, SecondOpinion, Suggestion}, catalog::Edit};
use crate::messages::{render_message, store_message};


#[derive(Clone, Copy, Deserialize, PartialEq, Serialize)]
#[serde(rename_all="lowercase")]
enum Phase { Organizing, Running, Cancelling, Paused, Applying, Done, Cancelled, Error }
#[derive(Clone, Deserialize, Serialize)]
pub(super) struct Progress {
    id: String, state: Phase, kinds: Vec<Scope>, total: usize, done: usize, agreed: usize, disputed: usize, failed: usize, skipped: usize, placed: usize,
    cost_usd: f64, max_usd: Option<f64>, undoable: bool, started: String, finished: Option<String>, error: Option<String>,
    #[serde(skip)] cancelling: bool,
    #[serde(skip)] current: Option<ItemCheckpoint>,
}
impl Progress {
    pub(super) fn active(&self) -> bool { matches!(self.state, Phase::Organizing | Phase::Running | Phase::Paused | Phase::Applying | Phase::Cancelling) }
}
#[derive(Serialize, Deserialize)]
struct Order { max_usd_per_call: f64, plugin: String, revision: String, free: Vec<String>, items: Vec<Item>, #[serde(default)] bootstrap: Vec<Scope>, #[serde(default)] draft_per_call: f64, #[serde(default = "default_locale")] locale: String }
fn default_locale() -> String { "zh-TW".into() }
#[derive(Serialize, Deserialize)]
struct Row { item: Item, sha: ContentHash, first: Answer, second: Option<Answer> }
impl Row {
    fn placed(&self) -> bool { self.first.category.is_some() && self.first.confidence >= 0.8 && self.second.as_ref().is_none_or(|s| s.category == self.first.category && s.confidence >= 0.8) }
}
#[derive(Deserialize, Serialize)]
struct Snapshot { info: Progress, cancelling: bool, reserved: f64, #[serde(default)] current: Option<ItemCheckpoint> }
#[derive(Clone, Deserialize, Serialize)]
struct LaneResult { answer: Option<Answer>, model: Option<String>, cost_usd: f64 }
#[derive(Clone, Deserialize, Serialize)]
struct ItemCheckpoint { sha: ContentHash, first: LaneResult, second: Option<LaneResult> }
impl ItemCheckpoint {
    fn row(self, item: &Item) -> Option<Row> {
        let second = self.second.and_then(|lane|lane.answer);
        let (first, second) = match self.first.answer { Some(answer) => (answer, second), None => (second?, None) };
        Some(Row { item:item.clone(), sha:self.sha, first, second })
    }
}
fn persist(dir: &FsPath, p: &Progress, reserved: f64) -> Result<()> {
    save(&dir.join("state.json"), &json!({"info":p,"cancelling":p.cancelling,"reserved":reserved,"current":p.current}))
}
pub(super) fn restore(dir: &FsPath) -> Result<Option<Progress>> {
    let path = dir.join("state.json");
    if !path.try_exists()? { return Ok(None); }
    let Snapshot { mut info, cancelling, reserved, current } = load(&path)?;
    info.current = current;
    info.cancelling = cancelling;
    info.cost_usd = (info.cost_usd + reserved).min(info.max_usd.unwrap_or_default());
    if !info.active() { return Ok(None); }
    if !uuid::Uuid::try_parse(&info.id).is_ok_and(|id|id.simple().to_string() == info.id) {return Err(crate::plugins::storage().into());}
    info.state = Phase::Paused;
    Ok(Some(info))
}
fn update<T>(jobs: &Jobs, f: impl FnOnce(&mut Progress) -> T) -> Result<T> {
    let mut guard = jobs.lock();
    guard.reserved = 0.0;
    let p = guard.batch.as_mut().expect("batch");
    let out = f(p);
    persist(&jobs.dir, p, 0.0)?;
    Ok(out)
}
fn spawn(app: App, jobs: &mut JobsInner, id: String, owner: std::sync::Arc<fs::File>) {
    jobs.task = Some(tokio::spawn(async move {
        let result = work(&app, &id, &owner).await;
        if let Err(e) = result {
            let reserved = app.0.judging.lock().reserved;
            if update(&app.0.judging, |p| {
                p.cost_usd += reserved;
                p.state = Phase::Error; p.finished = Some(now()); p.error = Some(store_message(&classify(e).2));
            }).is_ok() { let _ = fs::remove_dir_all(app.0.judging.dir.join(&id)); }
        }
    }).abort_handle());
}
pub(crate) async fn start_batch(State(app): State<App>, b: Bytes) -> Response {
    let locale = repograph_core::i18n::current().tag().to_owned();
    super::super::run(app, move |app,i| {
        let start: Start = body(&b)?;
        let (plan, items) = consume(app, i, &start)?;
        let mut jobs = app.0.judging.lock();
        if jobs.batch.as_ref().is_some_and(Progress::active) { return Err(conflict(repograph_core::tr!("server.message_182"))); }
        let owner = app.0.judging.claim(&mut jobs)?;
        if restore(&app.0.judging.dir)?.is_some() { return Err(conflict(repograph_core::tr!("server.message_183"))); }
        jobs.take_token(&start.token)?;
        let id = id();
        let dir = app.0.judging.dir.join(&id);
        private_dir(&dir)?;
        let max_usd_per_call = plan.estimate.paid.as_ref().map_or(0.0,|p|p.max_usd_per_call);
        let p = Progress {id:id.clone(),state:if plan.bootstrap.is_empty() {Phase::Running} else {Phase::Organizing},kinds:plan.request.kinds,total:items.len(),done:0,agreed:0,disputed:0,failed:0,skipped:0,placed:0,
            cost_usd:0.0,max_usd:plan.estimate.paid.filter(|_|start.allow_paid).map(|p|p.max_usd),undoable:false,started:now(),finished:None,error:None,cancelling:false,current:None};
        save(&dir.join("order.json"), &Order {max_usd_per_call,plugin:plan.plugin,revision:plan.revision,free:plan.estimate.free_models,items,bootstrap:plan.bootstrap,draft_per_call:plan.draft_per_call,locale})?;
        persist(&app.0.judging.dir, &p, 0.0)?;
        let out = json_response(StatusCode::ACCEPTED, &p);
        jobs.batch = Some(p);
        spawn(app.clone(), &mut jobs, id, owner);
        Ok(out)
    }).await
}
pub(crate) async fn batch(State(app): State<App>) -> Response {
    super::super::run(app, |app,i| {
        let p = app.0.judging.lock().batch.clone();
        let store = app.catalog(i)?;
        Ok(ok(&p.map(|mut p| {
            p.undoable = store.latest_undo_is(&p.id);
            p.error = p.error.as_deref().map(|message| render_message(message, repograph_core::i18n::current()));
            p
        })))
    }).await
}
async fn control(app: App, id: String, cancel: bool) -> Response {
    super::super::run(app, move |app,_| {
        writable(app)?;
        let mut jobs = app.0.judging.lock();
        let owner = app.0.judging.claim(&mut jobs)?;
        if jobs.batch.as_ref().is_some_and(|p| p.state == Phase::Paused) { jobs.batch = restore(&app.0.judging.dir)?; }
        let reserved = jobs.reserved;
        let p = jobs.batch.as_mut().filter(|p| p.id == id).ok_or_else(|| crate::error::missing(repograph_core::tr!("server.message_184")))?;
        let paused = p.state == Phase::Paused;
        if !(paused || cancel && matches!(p.state,Phase::Organizing | Phase::Running | Phase::Cancelling)) { return Err(conflict(repograph_core::tr!("server.message_185"))); }
        p.cancelling |= cancel;
        p.state = if p.cancelling { Phase::Cancelling } else { Phase::Running };
        persist(&app.0.judging.dir, p, reserved)?;
        let out = ok(p);
        if paused { spawn(app.clone(), &mut jobs, id, owner); }
        Ok(out)
    }).await
}
pub(crate) async fn resume(State(app): State<App>, Path(id): Path<String>) -> Response { control(app,id,false).await }
pub(crate) async fn cancel(State(app): State<App>, Path(id): Path<String>) -> Response { control(app,id,true).await }

pub(super) fn categories(i: &Generation, kind: Scope) -> Vec<Value> {
    let ns = i.repo.settings.config.taxonomy.nodes(kind);
    let mut paths = HashMap::with_capacity(ns.len());
    ns.iter().map(|n| {
        let path = n.id.rsplit_once('/').and_then(|(p,_)| paths.get(p)).map_or_else(|| n.label.get().to_owned(), |base: &String| format!("{base} / {}",n.label));
        let value = json!({"id":n.id,"label":n.label,"note":n.note,"path":path});
        paths.insert(n.id.as_str(), path); value
    }).collect()
}
#[derive(Serialize)]
struct ClassifyRequest<'a> {
    lane: &'a str,
    avoid_models: &'a [&'a str],
    allow_paid: bool,
    budget_usd: f64,
    categories: &'a [Value],
    guide: Option<&'a str>,
    item: &'a Value,
}
struct Evidence { sha: ContentHash, payload: Value }
fn evidence(app: &App, i: &Generation, item: &Item, temp: &FsPath) -> Option<Evidence> {
    let f = i.repo.file(&item.path)?;
    if f.private_key || !i.repo.unchanged(f) { return None; }
    let sha = i.repo.hash(f)?;
    let dst = temp.join("thumbnail");
    let text = match item.kind {
        Scope::Assets => { let image = thumb(app,i,&item.path)?; let next = temp.join("next"); fs::hard_link(image,&next).ok()?; fs::rename(next,&dst).ok()?; None }
        Scope::Docs => { if dst.exists() { fs::remove_file(dst).ok()?; } Some(excerpt(i,&item.path,1500)?) }
    };
    if !i.repo.unchanged(f) { return None; }
    Some(Evidence {sha, payload:json!({"kind":item.kind,"path":item.path,"sha256":sha,"title":title(i,&item.path),"excerpt":text,"image":item.kind == Scope::Assets})})
}
fn answer(v: &Value, cats: &[Value], avoid: Option<&str>) -> Option<Answer> {
    let category = match v["decision"].as_str()? {
        "category" => { let id = v["category"].as_str()?; if !cats.iter().any(|n| n["id"] == id) { return None; } Some(id.into()) }
        "none" => None, _ => return None,
    };
    let model = v["model"].as_str()?;
    let confidence = v["confidence"].as_f64()?;
    let reason = v["reason"].as_str()?;
    if avoid == Some(model) || model.trim().is_empty() || !(0.0..=1.0).contains(&confidence) || (category.is_some() && reason.trim().is_empty()) || reason.len() > 4096 { return None; }
    Some(Answer { category,confidence,model:model.into(),reason:reason.into() })
}
trait Classifier {
    async fn send(&mut self, request: &ClassifyRequest<'_>) -> Result<Option<Value>>;
}
struct Worker<'a> { lease: &'a Lease, image: &'a FsPath, process: Option<crate::plugins::Process> }
impl Classifier for Worker<'_> {
    async fn send(&mut self, request: &ClassifyRequest<'_>) -> Result<Option<Value>> {
        if self.process.is_none() { self.process = Some(self.lease.start(&Action::Classify {image:self.image})?); }
        match self.process.as_mut().expect("process").exchange(request).await {
            Ok(value) => Ok(Some(value)),
            Err(_) => {
                self.process = None;
                if self.lease.cancel.is_cancelled() { return Err(crate::plugins::stopped().into()); }
                Ok(None)
            }
        }
    }
}
async fn judge_item(jobs: &Jobs, order: &Order, ev: &Evidence, cats: &[Value], guide: Option<&str>, worker: &mut impl Classifier) -> Result<()> {
    let budget = {
        let mut guard = jobs.lock();
        let p = guard.batch.as_ref().expect("batch");
        if p.current.as_ref().is_some_and(|c| c.sha != ev.sha) { return Ok(()); }
        let budget = if p.max_usd.is_some() { order.max_usd_per_call } else { 0.0 };
        if budget > 0.0 {
            persist(&jobs.dir, p, budget)?;
            guard.reserved = budget;
        }
        budget
    };
    let req = ClassifyRequest { lane:"first", avoid_models:&[], allow_paid:budget > 0.0, budget_usd:budget, categories:cats, guide, item:&ev.payload };
    let reply = worker.send(&req).await?;
    let model = reply.as_ref().and_then(|v|v["model"].as_str());
    let free = model.is_some_and(|m|order.free.iter().any(|f| f == m));
    let cost = reply.as_ref().and_then(|v|v["cost_usd"].as_f64()).unwrap_or(if free {0.0} else {budget}).max(0.0);
    let result = LaneResult { answer:reply.as_ref().and_then(|v|answer(v,cats,None)), model:model.map(str::to_owned), cost_usd:cost };
    update(jobs, |p| {
        p.cost_usd += cost;
        p.current = Some(ItemCheckpoint {sha:ev.sha, first:result, second:None});
    })?;
    Ok(())
}
async fn organize(app: &App, id: &str, order: &Order, lease: &Lease) -> Result<()> {
    let jobs = &app.0.judging;
    for &kind in &order.bootstrap {
        if app.index().await?.repo.settings.config.taxonomy.nodes(kind).is_empty() {
            update(jobs, |p| if p.state == Phase::Running { p.state = Phase::Organizing })?;
            let budget = {
                let mut guard = jobs.lock();
                let p = guard.batch.as_ref().expect("batch");
                let budget = if p.max_usd.is_some() { order.draft_per_call } else { 0.0 };
                if budget > 0.0 { persist(&jobs.dir, p, budget)?; guard.reserved = budget; }
                budget
            };
            let folders = super::drafts::Folders { budget, free: &order.free, tag: id, plugin: &order.plugin, revision: &order.revision };
            let (spent, outcome) = super::drafts::organize(app, lease, kind, folders).await;
            let cost = spent.unwrap_or_else(|| jobs.lock().reserved);
            update(jobs, |p| p.cost_usd += cost)?;
            outcome?;
        }
    }
    update(jobs, |p| if p.state == Phase::Organizing { p.state = Phase::Running })
}
fn jobs_cancelling(app: &App) -> bool { app.0.judging.lock().batch.as_ref().is_some_and(|p| p.cancelling) }
async fn work(app: &App, id: &str, owner: &std::sync::Arc<fs::File>) -> Result<()> {
    let dir = app.0.judging.dir.join(id);
    let order: Order = load(&dir.join("order.json"))?;
    let mut lease = lease(app,&order.plugin,&order.revision).await?;
    lease.locale = repograph_core::i18n::Locale::parse(&order.locale).unwrap_or(repograph_core::i18n::Locale::ZhTw);
    if !jobs_cancelling(app) { organize(app, id, &order, &lease).await?; }
    let i = app.index().await?;
    fs::create_dir_all(&app.0.cache_dir)?;
    let temp = std::sync::Arc::new(tempfile::tempdir_in(&app.0.cache_dir)?);
    let mut worker = Worker {lease:&lease, image:temp.path(), process:None};
    let assets = categories(&i,Scope::Assets); let docs = categories(&i,Scope::Docs);
    let jobs = &app.0.judging;
    let start = jobs.lock().batch.as_ref().expect("batch").done;
    for (n,it) in order.items.iter().enumerate().skip(start) {
        let (cancelling, complete) = {
            let guard = jobs.lock(); let p = guard.batch.as_ref().expect("batch");
            (p.cancelling, p.current.is_some())
        };
        if cancelling && !complete { break; }
        if lease.cancel.is_cancelled() { return Err(crate::plugins::stopped().into()); }
        if !cancelling && !complete {
            let evidence = { let (app,i,it,temp) = (app.clone(),i.clone(),it.clone(),temp.clone()); tokio::task::spawn_blocking(move || evidence(&app,&i,&it,temp.path())).await? };
            if let Some(ev) = evidence {
                let cats = if it.kind == Scope::Assets { &assets } else { &docs };
                judge_item(jobs, &order, &ev, cats, guide(&i), &mut worker).await?;
            }
        }
        let completed = jobs.lock().batch.as_ref().expect("batch").current.clone();
        let row = completed.and_then(|c|c.row(it));
        if let Some(row) = &row { save(&dir.join(n.to_string()), row)?; }
        update(jobs, |p| {
            p.current = None;
            match row { Some(r) if r.placed() => p.agreed += 1, Some(_) => p.disputed += 1, None => p.failed += 1 }
            p.done += 1;
        })?;
    }
    if let Some(process) = worker.process { process.finish().await?; }
    update(jobs,|p|p.state = Phase::Applying)?;
    let gate = app.0.taxonomy_gate.clone().read_owned().await;
    let (app,id,owner) = (app.clone(),id.to_owned(),owner.clone());
    tokio::task::spawn_blocking(move || -> Result<()> {
        let (_gate, _owner) = (gate, owner);
        let n = app.0.judging.lock().batch.as_ref().expect("batch").done;
        let mut rows = Vec::new();
        for n in 0..n { let path = dir.join(n.to_string()); if path.try_exists()? { rows.push(load(&path)?); } }
        let i = app.current_index();
        let store = app.catalog(&i)?.tag_undo(id.clone());
        let (_, (placed,skipped)) = app.0.plugins.registry.with_grant(&order.plugin,&order.revision, || store.patch(None,|c| apply(&i,c,&id,&order.plugin,&rows)))?;
        update(&app.0.judging,|p| {p.placed = placed; p.skipped = skipped; p.finished = Some(now()); p.state = if p.cancelling {Phase::Cancelled} else {Phase::Done};})?;
        let _ = fs::remove_dir_all(dir);
        Ok(())
    }).await??;
    Ok(())
}
fn apply(i: &repograph_core::index::Index, c: &mut CatalogFile, id: &str, plugin: &str, rows: &[Row]) -> Result<Edit<(usize,usize)>> {
    let pending: HashMap<_, _> = rows.iter().map(|r| ((r.item.path.as_str(),r.item.kind),r)).collect();
    let ready: Vec<_> = i.judge_population(c).filter(|(_,_,a)| a.category.is_none() && a.suggestion.is_none())
        .filter_map(|(f,k,_)| pending.get(&(f.path.as_ref(),k)).copied()).collect();
    let mut skipped = rows.len() - ready.len();
    let mut placed = 0;
    let at = now();
    for r in ready {
        let path = &r.item.path; let kind = r.item.kind;
        let tax = &i.repo.settings.config.taxonomy;
        if i.repo.live_hash(path).ok() != Some(r.sha) || [Some(&r.first), r.second.as_ref()].into_iter().flatten().any(|a| a.category.as_deref().is_some_and(|id|!tax.known(kind,id))) { skipped += 1; continue; }
        let first = Suggestion {sha256:Some(r.sha),category:r.first.category.clone(),maturity:None,tags:vec![],needs_vision:false,reason:r.first.reason.clone(),confidence:r.first.confidence,by:format!("batch:{id}"),model:Some(r.first.model.clone()),at:at.clone()};
        let (category,source,suggestion,opinion,sha,updated) = match kind {
            Scope::Assets => { let m = c.assets.entry(path.clone()).or_default(); (&mut m.category,&mut m.category_source,&mut m.suggestion,&mut m.second_opinion,&mut m.sha256,&mut m.updated_at) }
            Scope::Docs => { let m = c.docs.entry(path.clone()).or_default(); (&mut m.category,&mut m.category_source,&mut m.suggestion,&mut m.second_opinion,&mut m.sha256,&mut m.updated_at) }
        };
        *sha = Some(r.sha); updated.clone_from(&at);
        *opinion = r.second.as_ref().map(|a| SecondOpinion { sha256:r.sha,suggestion_at:at.clone(),category:a.category.clone(),provider:plugin.into(),model:a.model.clone(),confidence:a.confidence,reason:Some(a.reason.clone()),judged_at:Some(at.clone()),accepted_first:None });
        if r.placed() { category.clone_from(&first.category); *source = Some(CatalogSource::Agent); *suggestion = None; if let Some(o) = opinion.as_mut() { o.accepted_first = Some(first); } placed += 1; }
        else { *suggestion = Some(first); }
    }
    Ok(Edit::new((placed,skipped),rows.len() > skipped))
}

#[cfg(test)]
#[tokio::test]
async fn restart_after_paid_answer_buys_it_once() {
    struct Meter<'a> { dir: &'a FsPath, bought: usize, spend: f64 }
    impl Classifier for Meter<'_> {
        async fn send(&mut self, q: &ClassifyRequest<'_>) -> Result<Option<Value>> {
            let state: Snapshot = load(&self.dir.join("state.json"))?;
            assert!(q.allow_paid);
            assert_eq!(q.lane, "first");
            assert!(q.avoid_models.is_empty());
            assert_eq!(state.reserved, q.budget_usd);
            assert_eq!(state.info.cost_usd, self.spend);
            self.bought += 1;
            self.spend += 0.0625;
            if q.item["invalid"] == true { return Ok(Some(json!({"decision":"category","category":"unknown","model":"paid","cost_usd":0.0625}))); }
            Ok(Some(json!({"decision":"category", "category":"one", "confidence":if q.item["unsure"] == true {0.6} else {0.9}, "reason":"Matches category", "model":"paid", "cost_usd":0.0625})))
        }
    }
    let tmp = tempfile::tempdir().unwrap();
    let open = |batch| Jobs { dir: tmp.path().to_owned(), inner: Mutex::new(JobsInner {batch, ..Default::default()}) };
    let order = Order { max_usd_per_call:0.125, plugin:"judge".into(), revision:"1".into(), free:vec![], items:vec![Item {kind:Scope::Docs, path:"one.md".into()}], bootstrap:vec![], draft_per_call:0.0, locale:default_locale() };
    let p = Progress { id:id(), state:Phase::Running, kinds:vec![Scope::Docs], total:1, done:0, agreed:0, disputed:0, failed:0, skipped:0, placed:0, cost_usd:0.0, max_usd:Some(0.25), undoable:false, started:now(), finished:None, error:None, cancelling:false, current:None };
    let cats = [json!({"id":"one"})];
    let ev = Evidence {sha:serde_json::from_value(json!("11".repeat(32))).unwrap(), payload:json!({"kind":"docs","path":"one.md"})};
    let mut meter = Meter {dir:tmp.path(), bought:0, spend:0.0};
    let jobs = open(Some(p));
    judge_item(&jobs, &order, &ev, &cats, None, &mut meter).await.unwrap();
    drop(jobs);
    let paused = restore(tmp.path()).unwrap().unwrap();
    assert!(paused.state == Phase::Paused);
    assert_eq!(paused.cost_usd, 0.0625);
    assert_eq!(paused.current.as_ref().unwrap().first.cost_usd, 0.0625);
    let mut p = open(Some(paused)).lock().batch.take().unwrap();
    assert_eq!(meter.bought, 1);
    let row = p.current.take().unwrap().row(&order.items[0]).unwrap();
    assert!(row.placed());
    assert!(row.second.is_none());
    p.cost_usd = 0.0;
    meter.spend = 0.0;
    let jobs = open(Some(p));
    judge_item(&jobs, &order, &Evidence { payload:json!({"invalid":true}), ..ev }, &cats, None, &mut meter).await.unwrap();
    let mut p = jobs.lock().batch.take().unwrap();
    let checkpoint = p.current.take().unwrap();
    assert!(checkpoint.first.answer.is_none());
    assert!(checkpoint.row(&order.items[0]).is_none());
    let jobs = open(Some(p));
    judge_item(&jobs, &order, &Evidence { payload:json!({"unsure":true}), ..ev }, &cats, None, &mut meter).await.unwrap();
    let row = jobs.lock().batch.take().unwrap().current.unwrap().row(&order.items[0]).unwrap();
    assert!(!row.placed());
    assert_eq!(row.first.category.as_deref(), Some("one"));
}

#[cfg(test)]
#[test]
fn apply_five_hundred_is_one_undoable_patch_and_skips_live_changes() {
    use repograph_core::{catalog::{CatalogStore, UndoHistory}, config::Settings, index::Index};
    let repo = tempfile::tempdir().unwrap();
    let root = repo.path(); let cfg = root.join("repograph.toml");
    fs::write(&cfg,"[[taxonomy.docs]]\nid='one'\nlabel='One'\n").unwrap();
    for n in 0..500 {fs::write(root.join(format!("doc{n}.md")),format!("# Sample {n}")).unwrap();}
    let i = Index::build(root.to_owned(),Settings::load(root,None).unwrap()).unwrap();
    let c = CatalogFile::default();
    let rows:Vec<_> = i.judge_population(&c).map(|(f,kind,_)| {
        let a = Answer {category:Some("one".into()),confidence:0.9,reason:"Matches sample".into(),model:"first".into()};
        Row {item:Item {kind,path:f.path.to_string()},sha:i.repo.hash(f).unwrap(),second:None,first:a}
    }).collect();
    assert_eq!(rows.len(),500);
    let store = CatalogStore::new(root,&i.repo.settings.config.scan,None).unwrap().with_history(std::sync::Arc::new(UndoHistory::new(root,Some(&cfg)).unwrap())).tag_undo("bench".into());
    let start = Instant::now();
    let (_,stats) = store.patch(None,|c|apply(&i,c,"bench","fixture",&rows)).unwrap();
    println!("apply-500 (catalog patch, including journal and fsync): {:?}",start.elapsed());
    assert_eq!(stats,(500,0)); assert!(store.latest_undo_is("bench"));
    store.undo(None, |_|Ok(())).unwrap();assert_eq!(store.read().unwrap().0,"empty");
    fs::write(root.join("doc0.md"),"# Edited by human").unwrap();fs::rename(root.join("doc1.md"),root.join("moved.md")).unwrap();
    let (_,stats) = store.patch(None,|c|apply(&i,c,"second","fixture",&rows)).unwrap();assert_eq!(stats,(498,2));
}

#[cfg(test)]
mod localized_error_tests {
    use crate::messages::{render_message, store_message, TEXT_CODE};
    use repograph_core::i18n::{Locale, text_in};

    #[test]
    fn persisted_and_legacy_errors_render_in_the_requested_locale() {
        let key = "server.message_185";
        let legacy = text_in(Locale::ZhTw, key, &[]);
        let stored = store_message(&legacy);
        assert!(stored.starts_with(TEXT_CODE));
        assert_eq!(render_message(&stored, Locale::En), text_in(Locale::En, key, &[]));
        assert_eq!(render_message(&legacy, Locale::ZhCn), text_in(Locale::ZhCn, key, &[]));
        assert_eq!(render_message("unrecognized diagnostic", Locale::En), "unrecognized diagnostic");
    }

    #[test]
    fn no_category_accepts_an_empty_reason() {
        let categories = [serde_json::json!({"id": "one"})];
        let mut value = serde_json::json!({"decision": "none", "confidence": 0.5, "reason": "", "model": "model"});
        assert!(super::answer(&value, &categories, None).is_some());
        value["decision"] = serde_json::json!("category");
        value["category"] = serde_json::json!("one");
        assert!(super::answer(&value, &categories, None).is_none());
    }
}
