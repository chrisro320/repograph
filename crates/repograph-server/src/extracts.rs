use crate::{error::classify, plugins::runtime::{self, CancellationToken, Prepared}, state::App};
use anyhow::{Result, ensure};
use repograph_core::{docs::ExtractedText, plugins::Point, refs::extracted::{self, Cached, Contribution, ExtractedFile, Origin}, scan::Repo};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap},
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, RwLock, RwLockReadGuard, atomic::{AtomicU64, Ordering}},
};

static FINISHED: AtomicU64 = AtomicU64::new(0);
pub(crate) fn finished() -> u64 { FINISHED.load(Ordering::Relaxed) }

const BATCH: usize = 16;

type Texts = BTreeMap<Arc<str>, ExtractedText>;
type Files = BTreeMap<Arc<str>, ExtractedFile>;

struct Run { revision: String, name: Arc<str>, running: bool, cancel: CancellationToken }

struct Job { root: PathBuf, dir: PathBuf, repo: Arc<Repo>, origin: Arc<Origin>, name: Arc<str>, cancel: CancellationToken }

#[derive(Default)]
pub(crate) struct Extracts { cancel: CancellationToken, runs: Mutex<BTreeMap<String, Run>>, texts: RwLock<Texts> }

impl Extracts {
    pub(crate) fn cancel(&self) { self.cancel.cancel(); }
    pub(crate) fn running(&self) -> bool { self.runs.lock().expect("extracts").values().any(|r| r.running) }
    pub(crate) fn pending(&self, id: &str, revision: &str) -> bool {
        self.runs.lock().expect("extracts").get(id).is_none_or(|r| r.revision != revision || r.running)
    }
    pub(crate) fn texts(&self) -> RwLockReadGuard<'_, Texts> { self.texts.read().expect("extracts") }
    pub(crate) fn plugins(&self) -> Vec<String> {
        self.runs.lock().expect("extracts").iter().map(|(id, r)| format!("{id}:{}", r.revision)).collect()
    }
    pub(crate) fn poll(self: &Arc<Self>, app: &App, repo: &Arc<Repo>) -> Result<()> {
        let mut runs = self.runs.lock().expect("extracts");
        let plugins = app.0.plugins.registry.sections(Point::Extractor, |m| Some(&m.name));
        runs.retain(|id, run| {
            let current = plugins.as_ref().is_ok_and(|plugins| plugins.iter().any(|(p, revision, _)| p == id && revision == &run.revision));
            if !current {
                run.cancel.cancel();
                self.texts.write().expect("extracts").retain(|_, e| !Arc::ptr_eq(&e.source, &run.name));
                app.update_contribution(self, id, None);
            }
            current
        });
        for (id, revision, name) in plugins? {
            if runs.contains_key(&id) { continue; }
            let name: Arc<str> = name.into();
            let cancel = self.cancel.child_token();
            let dir = app.0.cache_dir.clone();
            let origin = Arc::new(Origin { plugin_id: id.clone(), revision: revision.clone() });
            runs.insert(id, Run { revision, name: name.clone(), running: true, cancel: cancel.clone() });
            tokio::spawn(self.clone().execute(app.clone(), Job { root: repo.root.clone(), dir, repo: repo.clone(), origin, name, cancel }));
        }
        Ok(())
    }
    async fn execute(self: Arc<Self>, app: App, job: Job) {
        let (origin, name, cancel) = (job.origin.clone(), job.name.clone(), job.cancel.clone());
        let result = self.extract(job).await;
        tokio::task::spawn_blocking(move || {
            let id = &origin.plugin_id;
            if let Some(run) = self.runs.lock().expect("extracts").get_mut(id).filter(|r| Arc::ptr_eq(&r.name, &name)) {
                if !cancel.is_cancelled() {
                    match result {
                        Ok((files, old_dirs)) => {
                            let data = (!files.is_empty()).then(|| Arc::new(Contribution { origin: origin.clone(), files }));
                            app.update_contribution(&self, id, data);
                            if !cancel.is_cancelled() && Arc::ptr_eq(&app.current_index().extracts, &self) {
                                retire(old_dirs);
                            }
                        }
                        Err(e) => eprintln!("repograph: 外掛 {id} 擷取失敗：{}", classify(e).2),
                    }
                }
                run.running = false;
            }
            FINISHED.fetch_add(1, Ordering::Relaxed);
        }).await.expect("extract publication");
    }
    async fn extract(&self, job: Job) -> Result<(Files, Vec<PathBuf>)> {
        let Job { root, dir, repo, origin, name, cancel } = job;
        let id = &origin.plugin_id;
        let scan = {
            let (cancel, origin, repo) = (cancel.clone(), origin.clone(), repo.clone());
            tokio::task::spawn_blocking(move || -> Result<_> {
                let prepared = Prepared::resolve(&root, &origin.plugin_id, Point::Extractor, &runtime::capabilities())?;
                ensure!(prepared.revision() == origin.revision, "外掛版本已更新。");
                prepared.require_project_read()?;
                let section = prepared.manifest().extractor.as_ref().ok_or_else(runtime::invalid_reply)?;
                let dir = extracted::scoped_cache_dir(&dir, &origin.plugin_id, &origin.revision, &repo, section)?;
                let old_dirs = siblings(&dir);
                let mut cached = Vec::new();
                let mut pending = Vec::new();
                for f in extracted::eligible(&repo, section) {
                    ensure!(!cancel.is_cancelled(), "擷取工作已取消。");
                    let Some(hash) = repo.hash(f) else { continue };
                    let sha = hash.to_string();
                    match extracted::load_cache(&dir, &f.path, &sha)? {
                        Cached::Hit(item) => cached.extend(item.map(|item| (f.path.clone(), item))),
                        Cached::Miss => pending.push((f.path.clone(), sha)),
                    }
                }
                Ok((prepared, cached, pending, dir, old_dirs))
            })
        };
        let (prepared, cached, pending, dir, old_dirs) = scan.await??;
        let mut indexed = Files::new();
        self.merge(&name, &cancel, &mut indexed, cached);
        for batch in pending.chunks(BATCH) {
            let files: Vec<Value> = batch.iter().map(|(path, sha)| json!({"path": path.as_ref(), "sha256": sha})).collect();
            let rows = match prepared.run("extract_batch", vec![json!({"files": files})], cancel.clone(), |v, _| runtime::entries(Point::Extractor, v)).await {
                Ok(mut output) => output.results.pop().unwrap_or_default(),
                Err(e) => {
                    let fault = classify(e);
                    if cancel.is_cancelled() || fault.1 == "breaker_open" { return Err(fault.into()); }
                    eprintln!("repograph: 外掛 {id} 略過一批無法擷取的文件：{}", fault.2);
                    continue;
                }
            };
            let (dir, batch, repo) = (dir.clone(), batch.to_vec(), repo.clone());
            let items = tokio::task::spawn_blocking(move || store(&dir, &repo, batch, rows)).await??;
            self.merge(&name, &cancel, &mut indexed, items);
            FINISHED.fetch_add(1, Ordering::Relaxed);
        }
        Ok((indexed, old_dirs))
    }
    fn merge(&self, name: &Arc<str>, cancel: &CancellationToken, indexed: &mut Files, items: Vec<(Arc<str>, ExtractedFile)>) {
        let mut map = self.texts.write().expect("extracts");
        if cancel.is_cancelled() { return; }
        for (path, item) in items {
            if let Some(text) = item.text_excerpt.as_ref().filter(|t| !t.trim().is_empty()) {
                map.entry(path.clone()).or_insert_with(|| ExtractedText { source: name.clone(), text: text.clone() });
            }
            indexed.insert(path, item);
        }
    }
}

fn siblings(files: &Path) -> Vec<PathBuf> {
    let generation = files.parent().expect("cache generation");
    fs::read_dir(generation.parent().expect("plugin cache")).into_iter().flatten().flatten()
        .filter(|e| e.file_type().is_ok_and(|ty| ty.is_dir()))
        .map(|e| e.path()).filter(|p| p != generation && p.join("files").is_dir()).collect()
}

fn retire(old_dirs: Vec<PathBuf>) {
    for old in old_dirs {
        match fs::remove_dir_all(old.join("files")) {
            Ok(()) => { let _ = fs::remove_dir(old); }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => eprintln!("repograph: 無法刪除舊的擷取快取：{e}"),
        }
    }
}

fn store(dir: &Path, repo: &Repo, batch: Vec<(Arc<str>, String)>, rows: Vec<Value>) -> Result<Vec<(Arc<str>, ExtractedFile)>> {
    let mut rows: HashMap<String, Value> = rows.into_iter().filter_map(|mut row| match row.as_object_mut()?.remove("path")? {
        Value::String(path) => Some((path, row)),
        _ => None,
    }).collect();
    let mut items = Vec::new();
    for (path, sha) in batch {
        if !repo.file(&path).is_some_and(|f| repo.unchanged(f)) { continue; }
        let item = rows.remove(path.as_ref()).unwrap_or(Value::Null);
        let dir = dir.join(path.as_ref());
        fs::create_dir_all(&dir)?;
        let mut tmp = tempfile::NamedTempFile::new_in(&dir)?;
        serde_json::to_writer(&mut tmp, &item)?;
        tmp.persist(dir.join(format!("{sha}.json")))?;
        if !item.is_null() {
            items.push((path, serde_json::from_value(item)?));
        }
    }
    Ok(items)
}
