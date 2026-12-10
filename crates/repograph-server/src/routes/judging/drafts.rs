use super::*;
use repograph_core::manage::{DraftEntry, adopt_nodes};
use std::collections::{BTreeMap, HashSet, VecDeque};

#[derive(Deserialize)]
struct Proposed { key: String, #[serde(default)] parent: Option<String>, #[serde(default)] label: String, #[serde(default)] note: String }
#[derive(Deserialize)]
struct Reply { nodes: Vec<Proposed> }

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
pub(super) fn doc_sample(i: &Generation, path: &str) -> Option<String> {
    let d = i.docs.get(path)?;
    let outline = d.headings.iter().map(|h|format!("{} {}","#".repeat(h.level as usize),h.text)).collect::<Vec<_>>().join("\n");
    Some(format!("{outline}\n\n{}",excerpt(i,path,600)?))
}
fn sample_json(i: &Generation, kind: Scope, n: usize, path: &str) -> Value {
    json!({"key":format!("s{n}"),"path":path,"title":title(i,path),"excerpt":if kind == Scope::Docs { doc_sample(i,path) } else { None },"image":kind == Scope::Assets})
}
pub(super) fn request(i: &Generation, kind: Scope, samples: Vec<Value>) -> Value {
    json!({"kind":kind,"guide":guide(i),"existing":[],"max_leaf":i.repo.settings.config.taxonomy.max_leaf,"samples":samples})
}
pub(super) fn chars(app: &App, i: &Generation, kind: Scope) -> (usize, usize) {
    let paths = sample(app, i, kind);
    let samples = paths.iter().enumerate().map(|(n,p)| sample_json(i,kind,n,p)).collect();
    (paths.len(), utf16(&request(i, kind, samples)))
}
fn tidy(proposed: Vec<Proposed>) -> Vec<DraftEntry> {
    let mut seen = HashSet::new();
    let mut dropped: HashMap<String, Option<String>> = HashMap::new();
    let mut kept = Vec::new();
    for p in proposed {
        let key = p.key.trim().to_owned();
        if key.is_empty() || !seen.insert(key.clone()) { continue; }
        let label = p.label.trim().to_owned();
        if label.is_empty() { dropped.insert(key, p.parent); continue; }
        kept.push(DraftEntry { key, parent: p.parent, label, note: p.note.trim().to_owned(), existing: None });
    }
    let keys: HashSet<String> = kept.iter().map(|e| e.key.clone()).collect();
    for e in &mut kept {
        let mut hops = 0;
        while let Some(parent) = e.parent.clone() && !keys.contains(&parent) && hops < 64 {
            e.parent = dropped.get(&parent).cloned().flatten();
            hops += 1;
        }
        if e.parent.as_ref().is_some_and(|p| !keys.contains(p) || *p == e.key) { e.parent = None; }
    }
    let mut placed = HashSet::new();
    let mut out = Vec::with_capacity(kept.len());
    while !kept.is_empty() {
        let before = kept.len();
        kept.retain(|e| {
            if e.parent.as_ref().is_none_or(|p| placed.contains(p)) { placed.insert(e.key.clone()); out.push(e.clone()); false } else { true }
        });
        if kept.len() == before { kept[0].parent = None; }
    }
    out
}
pub(super) struct Folders<'a> { pub(super) budget: f64, pub(super) free: &'a [String], pub(super) tag: &'a str, pub(super) plugin: &'a str, pub(super) revision: &'a str }
pub(super) async fn organize(app: &App, lease: &Lease, kind: Scope, folders: Folders<'_>) -> (Option<f64>, Result<()>) {
    let mut spent = Some(0.0);
    let outcome = create(app, lease, kind, &folders, &mut spent).await;
    (spent, outcome)
}
async fn create(app: &App, lease: &Lease, kind: Scope, folders: &Folders<'_>, spent: &mut Option<f64>) -> Result<()> {
    let Folders { budget, free, tag, plugin, revision } = *folders;
    let i = app.ensure_config().await?;
    if !i.repo.settings.config.taxonomy.nodes(kind).is_empty() { return Ok(()); }
    let (dir, req) = { let (app,i) = (app.clone(),i.clone()); tokio::task::spawn_blocking(move || -> Result<_> {
        fs::create_dir_all(&app.0.cache_dir)?;
        let dir = tempfile::tempdir_in(&app.0.cache_dir)?;
        let mut samples = Vec::new();
        for (n,path) in sample(&app,&i,kind).into_iter().enumerate() {
            if kind == Scope::Assets {
                let Some(thumb) = thumb(&app,&i,&path) else { continue };
                repograph_core::thumbs::cache::stage_jpeg(&thumb,&dir.path().join(format!("s{n}.jpg")))?;
            }
            samples.push(sample_json(&i,kind,n,&path));
        }
        if samples.is_empty() { return Err(bad("找不到可以參考的檔案。")); }
        Ok((dir, request(&i,kind,samples)))
    }).await?? };
    let mut req = req;
    req["allow_paid"] = json!(budget > 0.0);
    req["budget_usd"] = json!(budget);
    *spent = None;
    let value = lease.call::<Value>(Action::DraftTaxonomy{images:dir.path()},&serde_json::to_vec(&req)?,Value::is_object).await?;
    let is_free = value["model"].as_str().is_some_and(|m| free.iter().any(|f| f == m));
    let cost = value["cost_usd"].as_f64().unwrap_or(if is_free {0.0} else {budget});
    if cost < 0.0 || cost > budget && (budget == 0.0 || cost - budget > f64::EPSILON * cost) { return Err(bad("外掛回報的費用超出確認上限，已停止工作。")); }
    *spent = Some(cost);
    if value["decision"] == "unavailable" {
        return Err(bad(match value["code"].as_str() {Some("no_model")=>"沒有能建立資料夾的模型，請檢查判讀設定。",Some("budget")=>"已達確認的花費上限，未建立資料夾。",_=>"模型供應商暫時無法建立資料夾。"}));
    }
    let entries = serde_json::from_value::<Reply>(value).map(|r| tidy(r.nodes)).map_err(|_| crate::plugins::malformed())?;
    if entries.is_empty() { return Err(bad("模型沒有提出任何資料夾。")); }
    let gate = app.0.taxonomy_gate.clone().write_owned().await;
    let (app,tag,plugin,revision) = (app.clone(),tag.to_owned(),plugin.to_owned(),revision.to_owned());
    tokio::task::spawn_blocking(move || -> Result<()> {
        let _gate = gate;
        let i = app.current_index();
        if !i.repo.settings.config.taxonomy.nodes(kind).is_empty() { return Ok(()); }
        let store = app.catalog(&i)?.tag_undo(tag);
        let (_, (_, next)) = app.0.plugins.registry.with_grant(&plugin,&revision,|| store.edit_project(None,|text,_| adopt_nodes(&i,text,kind,&entries,&[])))?;
        if let Some(next) = next { app.publish_config(next); }
        Ok(())
    }).await??;
    Ok(())
}

#[cfg(test)]
#[test]
fn tidy_repairs_model_trees() {
    let p = |key: &str, parent: Option<&str>, label: &str| Proposed { key: key.into(), parent: parent.map(Into::into), label: label.into(), note: String::new() };
    let out = tidy(vec![p("c", Some("b"), "C"), p("b", Some("a"), " "), p("a", None, "A"), p("a", None, "Dup"), p("d", Some("zz"), "D"), p("e", Some("f"), "E"), p("f", Some("e"), "F")]);
    let view: Vec<_> = out.iter().map(|e| (e.key.as_str(), e.parent.as_deref(), e.label.as_str())).collect();
    assert_eq!(view[..2], [("a", None, "A"), ("d", None, "D")]);
    assert!(view.contains(&("c", Some("a"), "C")));
    assert_eq!(view.len(), 5);
    let order: HashMap<&str, usize> = view.iter().enumerate().map(|(n, v)| (v.0, n)).collect();
    for (key, parent, _) in &view { if let Some(parent) = parent { assert!(order[parent] < order[key]); } }
}
