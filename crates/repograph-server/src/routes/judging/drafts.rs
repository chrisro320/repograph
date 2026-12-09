use super::*;
use crate::error::{bad, missing};
use axum::http::HeaderMap;
use repograph_core::{api::{Node, WriteResult}, manage::{DraftEntry, adopt_nodes}};
use std::collections::{BTreeMap, HashSet, VecDeque};

#[derive(Serialize)]
pub(super) struct Draft {
    id: String, kind: Scope, state: &'static str, nodes: Vec<DraftNode>, reason: String, model: Option<String>, cost_usd: f64, samples: usize, error: Option<String>, created: String,
    #[serde(skip)] expires: Instant,
    #[serde(skip)] original: Vec<Node>,
    #[serde(skip)] before_adopt: Option<String>,
}
impl Draft { pub(super) fn running(&self) -> bool { self.state == "running" && self.expires > Instant::now() } }
#[derive(Serialize)]
struct DraftNode { #[serde(flatten)] entry: DraftEntry, examples: Vec<Example> }
#[derive(Clone, Serialize)]
struct Example { path: String, title: String }
#[derive(Deserialize)]
struct Proposed { #[serde(flatten)] entry: DraftEntry, examples: Vec<String> }
#[derive(Deserialize)]
struct Reply { nodes: Vec<Proposed>, reason: String, model: String }
#[derive(Deserialize)]
struct Adopt { nodes: Vec<DraftEntry> }
fn gone() -> anyhow::Error { missing("找不到這份草稿，可能已被取代或到期。") }
fn get<'a>(jobs: &'a JobsInner,id: &str) -> Result<&'a Draft> { jobs.draft.as_ref().filter(|d| d.id == id && d.expires > Instant::now()).ok_or_else(gone) }
pub(super) fn sample(app: &App, i: &Generation, kind: Scope) -> Vec<String> {
    let files = i.repo.files.iter().filter(|f| Scope::of(f.kind) == Some(kind) && !f.private_key);
    if kind == Scope::Docs { return files.filter(|f|i.docs.get(&f.path).is_some() && i.repo.unchanged(f)).take(80).map(|f|f.path.to_string()).collect(); }
    let mut groups: BTreeMap<&str,VecDeque<&str>> = BTreeMap::new();
    for f in files.filter(|f|!f.noise) { groups.entry(repograph_core::paths::parent(&f.path)).or_default().push_back(&f.path); }
    let mut folders: VecDeque<_> = groups.into_values().collect();
    let mut paths = Vec::new();
    while paths.len() < 40 && let Some(mut folder) = folders.pop_front() {
        while let Some(path) = folder.pop_front() { if thumb(app,i,path).is_some() { paths.push(path.into()); break; } }
        if !folder.is_empty() { folders.push_back(folder); }
    }
    paths
}
pub(crate) async fn start_draft(State(app): State<App>, b: Bytes) -> Response {
    super::super::run(app, move |app,i| {
        let start: Start = body(&b)?;
        let (plan,items) = consume(app,i,&start,Work::Draft)?;
        let mut jobs = app.0.judging.lock();
        if jobs.batch.as_ref().is_some_and(batch::Progress::active) { return Err(conflict("請先完成或取消整批判讀。")); }
        let owner = app.0.judging.claim(&mut jobs)?;
        if batch::restore(&app.0.judging.dir)?.is_some() { return Err(conflict("請先完成或取消暫停的判讀。")); }
        jobs.take_token(&start.token)?;
        if let Some(old) = jobs.task.take() { old.abort(); }
        let id = id(); let kind = plan.request.kinds[0];
        let d = Draft {id:id.clone(),kind,state:"running",nodes:vec![],reason:String::new(),model:None,cost_usd:0.0,samples:items.len(),error:None,created:now(),expires:Instant::now()+Duration::from_secs(3600),original:i.repo.settings.config.taxonomy.nodes(kind).to_vec(),before_adopt:None};
        let out = json_response(StatusCode::ACCEPTED,&d); jobs.draft = Some(d);
        let weak = std::sync::Arc::downgrade(&app.0);
        let (app,i) = (app.clone(),i.clone());
        jobs.task = Some(tokio::spawn(async move {
            let _owner = owner;
            let result = work(&app,i,plan,items,start.allow_paid,&id).await;
            if let Err(e) = result && let Some(d) = app.0.judging.lock().draft.as_mut().filter(|d|d.id == id) {d.state="error";d.error=Some(classify(e).2);}
        }).abort_handle());
        if let Some(old) = jobs.expiry.take() { old.abort(); }
        jobs.expiry = Some(tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(3600)).await;
            if let Some(app) = weak.upgrade() {
                let mut jobs = app.judging.lock();
                if jobs.draft.as_ref().is_some_and(|d|d.expires <= Instant::now()) { jobs.draft = None; }
            }
        }).abort_handle());
        Ok(out)
    }).await
}
fn validate(original: &[Node], proposed: Vec<Proposed>, samples: &HashMap<String, Example>) -> Result<Vec<DraftNode>> {
    let invalid = || crate::plugins::malformed();
    if proposed.is_empty() { return Err(invalid().into()); }
    let mut ids = HashMap::new(); let mut existing = HashSet::new(); let mut out = Vec::with_capacity(proposed.len());
    for Proposed {entry,examples} in proposed {
        if entry.key.trim().is_empty() || ids.contains_key(&entry.key) || entry.label.trim().is_empty() || entry.parent.as_ref().is_some_and(|p|!ids.contains_key(p)) { return Err(invalid().into()); }
        if let Some(id) = &entry.existing {
            let n = original.iter().find(|n|n.id == *id).ok_or_else(invalid)?;
            if n.label != entry.label || n.note != entry.note || !existing.insert(id.clone()) || entry.parent.as_ref().and_then(|p|ids.get(p)).and_then(Option::as_deref) != id.rsplit_once('/').map(|p|p.0) || entry.parent.is_some() && !id.contains('/') {return Err(invalid().into());}
        }
        ids.insert(entry.key.clone(),entry.existing.clone());
        let mut mapped = Vec::new();
        for key in examples { let sample = samples.get(&key).ok_or_else(invalid)?; if mapped.len() < 4 && !mapped.iter().any(|s:&Example|s.path == sample.path) {mapped.push(sample.clone());} }
        out.push(DraftNode {entry,examples:mapped});
    }
    Ok(out)
}
pub(super) fn doc_sample(i: &Generation, path: &str) -> Option<String> {
    let d = i.docs.get(path)?;
    let outline = d.headings.iter().map(|h|format!("{} {}","#".repeat(h.level as usize),h.text)).collect::<Vec<_>>().join("\n");
    Some(format!("{outline}\n\n{}",excerpt(i,path,600)?))
}
pub(super) fn existing(i: &Generation, kind: Scope) -> Vec<Value> {
    i.repo.settings.config.taxonomy.nodes(kind).iter().map(|n|json!({"id":n.id,"label":n.label,"note":n.note,"parent":n.id.rsplit_once('/').map(|p|p.0)})).collect()
}
async fn work(app: &App, i: Generation, plan: Plan, items: Vec<Item>, allow: bool, id: &str) -> Result<()> {
    let lease = lease(app,&plan.plugin,&plan.revision).await?;
    let kind = plan.request.kinds[0];
    let budget = plan.estimate.paid.as_ref().filter(|_|allow).map_or(0.0,|p|p.max_usd.min(p.max_usd_per_call));
    let (dir,samples,examples) = { let (app,i)=(app.clone(),i.clone()); tokio::task::spawn_blocking(move || -> Result<_> {
        fs::create_dir_all(&app.0.cache_dir)?;
        let dir = tempfile::tempdir_in(&app.0.cache_dir)?;
        let mut samples = Vec::new(); let mut examples = HashMap::new();
        for (n,it) in items.iter().enumerate() {
            let f = i.repo.file(&it.path).filter(|f|!f.private_key && i.repo.unchanged(f)).ok_or_else(||conflict("樣本已變更，請重新估算。"))?;
            let key = format!("s{n}"); let title = title(&i,&it.path);
            let text = match kind {
                Scope::Assets => { let path = thumb(&app,&i,&it.path).ok_or_else(||bad("無法取得樣本縮圖。"))?; repograph_core::thumbs::cache::stage_jpeg(&path,&dir.path().join(format!("{key}.jpg")))?; None }
                Scope::Docs => { i.docs.get(&it.path).ok_or_else(||bad("找不到樣本文件。"))?; Some(doc_sample(&i,&it.path).ok_or_else(||bad("無法讀取文件文字。"))?) }
            };
            if !i.repo.unchanged(f) { return Err(conflict("樣本已變更，請重新估算。")); }
            samples.push(json!({"key":key,"path":it.path,"title":title,"excerpt":text,"image":kind == Scope::Assets}));
            examples.insert(key,Example{path:it.path.clone(),title:title.into()});
        }
        Ok((dir,samples,examples))
    }).await?? };
    let nodes = i.repo.settings.config.taxonomy.nodes(kind);
    let existing = existing(&i, kind);
    let req = json!({"kind":kind,"allow_paid":allow && budget > 0.0,"budget_usd":budget,"guide":guide(&i),"existing":existing,"max_leaf":i.repo.settings.config.taxonomy.max_leaf,"samples":samples});
    let result = lease.call::<Value>(Action::DraftTaxonomy{images:dir.path()},&serde_json::to_vec(&req)?,Value::is_object).await;
    let value = result.inspect_err(|_| {
        if let Some(d) = app.0.judging.lock().draft.as_mut().filter(|d|d.id == id) {d.cost_usd = budget;}
    })?;
    let cost = value["cost_usd"].as_f64().unwrap_or(if value["model"].as_str().is_some_and(|m|plan.estimate.free_models.iter().any(|f|f == m)) {0.0} else {budget});
    if cost < 0.0 || cost > budget {return Err(bad("外掛回報的費用超出確認上限。"));}
    app.0.plugins.registry.with_grant(&plan.plugin,&plan.revision,|| {
        let mut jobs = app.0.judging.lock(); let d = jobs.draft.as_mut().filter(|d|d.id == id).ok_or_else(gone)?;
        d.cost_usd = cost;
        if value["decision"] == "unavailable" { return Err(bad(match value["code"].as_str() {Some("no_model")=>"沒有可用的模型，請檢查判讀設定。",Some("budget")=>"已達確認的花費上限，未產生草稿。",_=>"模型供應商暫時無法產生草稿。"})); }
        let reply: Reply = serde_json::from_value(value).map_err(|_|crate::plugins::malformed())?;
        if reply.model.trim().is_empty() || reply.reason.trim().is_empty() || reply.reason.len()>4096 {return Err(crate::plugins::malformed().into());}
        d.nodes = validate(nodes,reply.nodes,&examples)?; d.reason=reply.reason; d.model=Some(reply.model); d.state="ready"; Ok(())
    })
}
pub(crate) async fn draft(State(app): State<App>, Path(id): Path<String>) -> Response {response(get(&app.0.judging.lock(),&id).map(ok))}
pub(crate) async fn discard(State(app): State<App>, Path(id): Path<String>) -> Response {
    response((|| { writable(&app)?; let mut jobs=app.0.judging.lock(); let d=get(&jobs,&id)?; if d.running() && let Some(task)=jobs.task.take() {task.abort();} jobs.draft=None; Ok(ok(&json!({"id":id}))) })())
}
pub(crate) async fn adopt(State(app): State<App>, Path(id): Path<String>, h: HeaderMap, b: Bytes) -> Response {
    super::super::access(app,true,move |app,i| {
        super::super::manage::require_config(app,i)?;
        let input: Adopt = body(&b)?;
        let mut jobs=app.0.judging.lock(); let d=get(&jobs,&id)?;
        if d.state != "ready" {return Err(conflict("草稿尚未完成。"));}
        let pinned:HashMap<_,_> = d.nodes.iter().filter_map(|n|Some((n.entry.key.as_str(),n.entry.existing.as_deref()?))).collect();
        if input.nodes.iter().filter(|n|n.existing.is_some()).count() != pinned.len() || input.nodes.iter().any(|n|n.existing.as_deref() != pinned.get(n.key.as_str()).copied()) {return Err(bad("請保留草稿中的原有類別。"));}
        let catalog = app.catalog(i)?;
        let (before, _) = catalog.read()?;
        let expected = super::super::catalog::expected(&h)?;
        if d.before_adopt.as_ref().is_some_and(|rev| rev != &before) {
            return Err(conflict("草稿已採用；請先復原上一次採用。"));
        }
        let (revision,(created,next))=catalog.edit_project(expected.or(Some(before.as_str())),|text,_|adopt_nodes(i,text,d.kind,&input.nodes,&d.original))?;
        if let Some(next)=next { app.publish_config(next); }
        if created > 0 {
            jobs.draft.as_mut().expect("locked draft exists").before_adopt = Some(before);
        }
        Ok(ok(&WriteResult {revision,item:json!({"created":created})}))
    }).await
}
