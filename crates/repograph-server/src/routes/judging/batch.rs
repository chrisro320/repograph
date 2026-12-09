use super::*;
use repograph_core::{api::{CatalogSource, SecondOpinion, Suggestion}, catalog::Edit};

#[derive(Clone, Copy, Deserialize, PartialEq, Serialize)]
#[serde(rename_all="lowercase")]
enum Phase { Running, Cancelling, Paused, Applying, Done, Cancelled, Error }
#[derive(Clone, Deserialize, Serialize)]
pub(super) struct Progress {
    id: String, state: Phase, kinds: Vec<Scope>, total: usize, done: usize, agreed: usize, disputed: usize, failed: usize, skipped: usize, placed: usize,
    cost_usd: f64, max_usd: Option<f64>, undoable: bool, started: String, finished: Option<String>, error: Option<String>,
    #[serde(skip)] cancelling: bool,
}
impl Progress {
    pub(super) fn active(&self) -> bool { matches!(self.state, Phase::Running | Phase::Paused | Phase::Applying | Phase::Cancelling) }
}
#[derive(Serialize, Deserialize)]
struct Order { max_usd_per_call: f64, plugin: String, revision: String, free: Vec<String>, items: Vec<Item> }
#[derive(Serialize, Deserialize)]
struct Row { item: Item, sha: ContentHash, first: Answer, second: Option<Answer> }
impl Row {
    fn agreed(&self) -> bool { self.first.category.is_some() && self.first.confidence >= 0.8 && self.second.as_ref().is_some_and(|s| s.category == self.first.category && s.confidence >= 0.8) }
}
#[derive(Deserialize, Serialize)]
struct Snapshot { info: Progress, cancelling: bool, reserved: f64 }
fn persist(dir: &FsPath, p: &Progress, reserved: f64) -> Result<()> {
    save(&dir.join("state.json"), &json!({"info":p,"cancelling":p.cancelling,"reserved":reserved}))
}
pub(super) fn restore(dir: &FsPath) -> Result<Option<Progress>> {
    let path = dir.join("state.json");
    if !path.try_exists()? { return Ok(None); }
    let Snapshot { mut info, cancelling, reserved } = load(&path)?;
    info.cancelling = cancelling;
    info.cost_usd = (info.cost_usd + reserved).min(info.max_usd.unwrap_or_default());
    if !info.active() { return Ok(None); }
    if !uuid::Uuid::try_parse(&info.id).is_ok_and(|id|id.simple().to_string() == info.id) {return Err(crate::plugins::storage().into());}
    info.state = Phase::Paused;
    Ok(Some(info))
}
fn update<T>(app: &App, f: impl FnOnce(&mut Progress) -> T) -> Result<T> {
    let jobs = &app.0.judging;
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
            if update(&app, |p| {
                p.cost_usd = (p.cost_usd + reserved).min(p.max_usd.unwrap_or_default());
                p.state = Phase::Error; p.finished = Some(now()); p.error = Some(classify(e).2);
            }).is_ok() { let _ = fs::remove_dir_all(app.0.judging.dir.join(&id)); }
        }
    }).abort_handle());
}
pub(crate) async fn start_batch(State(app): State<App>, b: Bytes) -> Response {
    super::super::run(app, move |app,i| {
        let start: Start = body(&b)?;
        let (plan, items) = consume(app, i, &start, Work::Classify)?;
        let mut jobs = app.0.judging.lock();
        if jobs.batch.as_ref().is_some_and(Progress::active) || jobs.draft.as_ref().is_some_and(super::drafts::Draft::running) { return Err(conflict("已有判讀工作，請先完成或取消。")); }
        let owner = app.0.judging.claim(&mut jobs)?;
        if restore(&app.0.judging.dir)?.is_some() { return Err(conflict("請先完成或取消暫停的判讀。")); }
        jobs.take_token(&start.token)?;
        let id = id();
        let dir = app.0.judging.dir.join(&id);
        private_dir(&dir)?;
        let max_usd_per_call = plan.estimate.paid.as_ref().map_or(0.0,|p|p.max_usd_per_call);
        let p = Progress {id:id.clone(),state:Phase::Running,kinds:plan.request.kinds,total:items.len(),done:0,agreed:0,disputed:0,failed:0,skipped:0,placed:0,
            cost_usd:0.0,max_usd:plan.estimate.paid.filter(|_|start.allow_paid).map(|p|p.max_usd),undoable:false,started:now(),finished:None,error:None,cancelling:false};
        save(&dir.join("order.json"), &Order {max_usd_per_call,plugin:plan.plugin,revision:plan.revision,free:plan.estimate.free_models,items})?;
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
        Ok(ok(&p.map(|mut p| { p.undoable = store.latest_undo_is(&p.id); p })))
    }).await
}
async fn control(app: App, id: String, cancel: bool) -> Response {
    super::super::run(app, move |app,_| {
        writable(app)?;
        let mut jobs = app.0.judging.lock();
        let owner = app.0.judging.claim(&mut jobs)?;
        if jobs.batch.as_ref().is_some_and(|p| p.state == Phase::Paused) { jobs.batch = restore(&app.0.judging.dir)?; }
        let reserved = jobs.reserved;
        let p = jobs.batch.as_mut().filter(|p| p.id == id).ok_or_else(|| crate::error::missing("找不到這批判讀。"))?;
        let paused = p.state == Phase::Paused;
        if !(paused || cancel && matches!(p.state,Phase::Running | Phase::Cancelling)) { return Err(conflict("這批判讀的狀態已改變。")); }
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

fn categories(i: &Generation, kind: Scope) -> Vec<Value> {
    let ns = i.repo.settings.config.taxonomy.nodes(kind);
    let mut paths = HashMap::with_capacity(ns.len());
    ns.iter().map(|n| {
        let path = n.id.rsplit_once('/').and_then(|(p,_)| paths.get(p)).map_or_else(|| n.label.clone(), |base: &String| format!("{base} / {}",n.label));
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
    if avoid == Some(model) || model.trim().is_empty() || !(0.0..=1.0).contains(&confidence) || reason.trim().is_empty() || reason.len() > 4096 { return None; }
    Some(Answer { category,confidence,model:model.into(),reason:reason.into() })
}
async fn work(app: &App, id: &str, owner: &std::sync::Arc<fs::File>) -> Result<()> {
    let dir = app.0.judging.dir.join(id);
    let order: Order = load(&dir.join("order.json"))?;
    let lease = lease(app,&order.plugin,&order.revision).await?;
    let i = app.index().await?;
    fs::create_dir_all(&app.0.cache_dir)?;
    let temp = std::sync::Arc::new(tempfile::tempdir_in(&app.0.cache_dir)?);
    let mut proc = None;
    let assets = categories(&i,Scope::Assets); let docs = categories(&i,Scope::Docs);
    let (start, max) = { let jobs = app.0.judging.lock(); let p = jobs.batch.as_ref().expect("batch"); (p.done,p.max_usd) };
    for (n,it) in order.items.iter().enumerate().skip(start) {
        if app.0.judging.lock().batch.as_ref().is_some_and(|p|p.cancelling) { break; }
        if lease.cancel.is_cancelled() { return Err(crate::plugins::stopped().into()); }
        let evidence = { let (app,i,it,temp) = (app.clone(),i.clone(),it.clone(),temp.clone()); tokio::task::spawn_blocking(move || evidence(&app,&i,&it,temp.path())).await? };
        let mut row = None;
        if let Some(ev) = &evidence {
            let cats = if it.kind == Scope::Assets { &assets } else { &docs };
            let mut first: Option<Answer> = None;
            let mut first_model = None;
            let mut second = None;
            for lane in ["first","second"] {
                let avoid = first_model.as_deref();
                let spent = app.0.judging.lock().batch.as_ref().expect("batch").cost_usd;
                let remaining = (max.unwrap_or_default() - spent).max(0.0).min(order.max_usd_per_call);
                if remaining > 0.0 {
                    let mut jobs = app.0.judging.lock(); jobs.reserved = remaining;
                    persist(&app.0.judging.dir, jobs.batch.as_ref().expect("batch"), remaining)?;
                }
                let req = ClassifyRequest { lane, avoid_models: avoid.as_slice(), allow_paid:remaining > 0.0,
                    budget_usd: remaining, categories: cats, guide: guide(&i), item: &ev.payload };
                if proc.is_none() { proc = Some(lease.start(&Action::Classify {image:temp.path()})?); }
                let reply = proc.as_mut().expect("process").exchange::<Value>(&req).await;
                let v = match reply { Ok(v) => v, Err(_) => { proc = None; if remaining > 0.0 { update(app, |p|p.cost_usd = (spent + remaining).min(max.unwrap_or_default()))?; }
                    if lease.cancel.is_cancelled() { return Err(crate::plugins::stopped().into()); } continue; } };
                let free = v["model"].as_str().is_some_and(|m| order.free.iter().any(|f| f == m));
                let cost = v["cost_usd"].as_f64().unwrap_or(if free { 0.0 } else { remaining });
                if cost < 0.0 || cost > remaining && (remaining == 0.0 || cost - remaining > f64::EPSILON * cost) { return Err(bad("外掛回報的費用超出確認上限，已停止工作。")); }
                if remaining > 0.0 { update(app, |p| p.cost_usd = (spent + cost).min(max.unwrap_or_default()))?; }
                let a = answer(&v,cats,avoid);
                if lane == "first" { first = a; first_model = v["model"].as_str().map(str::to_owned); } else { second = a; }
            }
            let (first,second) = match first { Some(a) => (Some(a),second), None => (second,None) };
            row = first.map(|first| Row { item:it.clone(),sha:ev.sha,first,second });
        }
        if let Some(row) = &row { save(&dir.join(n.to_string()),row)?; }
        update(app, |p| { p.done += 1; match &row { Some(r) if r.agreed() => p.agreed += 1, Some(_) => p.disputed += 1, None => p.failed += 1 } })?;
    }
    if let Some(proc) = proc { proc.finish().await?; }
    update(app,|p|p.state = Phase::Applying)?;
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
        update(&app,|p| {p.placed = placed; p.skipped = skipped; p.finished = Some(now()); p.state = if p.cancelling {Phase::Cancelled} else {Phase::Done};})?;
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
        if r.agreed() { category.clone_from(&first.category); *source = Some(CatalogSource::Agent); *suggestion = None; opinion.as_mut().expect("agreement").accepted_first = Some(first); placed += 1; }
        else { *suggestion = Some(first); }
    }
    Ok(Edit::new((placed,skipped),rows.len() > skipped))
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
        let a = Answer {category:Some("one".into()),confidence:0.9,reason:"對應樣本".into(),model:"first".into()};
        Row {item:Item {kind,path:f.path.to_string()},sha:i.repo.hash(f).unwrap(),second:Some(Answer {model:"second".into(),..a.clone()}),first:a}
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
