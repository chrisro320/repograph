use crate::{checks::enabled, error::classify, plugins::{Host, runtime::{self, CancellationToken, Prepared}}};
use anyhow::{Result, ensure};
use repograph_core::{docs::ExtractedText, kinds::extension, plugins::Point, scan::Repo};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap},
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, RwLock, RwLockReadGuard, atomic::{AtomicU64, Ordering}},
};

static FINISHED: AtomicU64 = AtomicU64::new(0);
pub(crate) fn finished() -> u64 { FINISHED.load(Ordering::Relaxed) }

const BATCH: usize = 16;

type Texts = BTreeMap<Arc<str>, ExtractedText>;

struct Run { revision: String, name: Arc<str>, running: bool, cancel: CancellationToken }

struct Job { root: PathBuf, dir: PathBuf, repo: Arc<Repo>, id: String, name: Arc<str>, cancel: CancellationToken }

#[derive(Default)]
pub(crate) struct Extracts { cancel: CancellationToken, runs: Mutex<BTreeMap<String, Run>>, texts: RwLock<Texts> }

impl Extracts {
    pub(crate) fn cancel(&self) { self.cancel.cancel(); }
    pub(crate) fn running(&self) -> bool { self.runs.lock().expect("extracts").values().any(|r| r.running) }
    pub(crate) fn texts(&self) -> RwLockReadGuard<'_, Texts> { self.texts.read().expect("extracts") }
    pub(crate) fn poll(self: &Arc<Self>, host: &Host, repo: &Arc<Repo>, cache: &Path) -> Result<Vec<String>> {
        let plugins = enabled(&host.registry, Point::Extractor)?;
        let mut runs = self.runs.lock().expect("extracts");
        runs.retain(|id, run| {
            let current = plugins.iter().any(|p| &p.id == id && p.revision == run.revision);
            if !current {
                run.cancel.cancel();
                self.texts.write().expect("extracts").retain(|_, e| !Arc::ptr_eq(&e.source, &run.name));
            }
            current
        });
        let mut keys = Vec::with_capacity(plugins.len());
        for plugin in plugins {
            keys.push(format!("{}:{}", plugin.id, plugin.revision));
            if runs.contains_key(&plugin.id) { continue; }
            let name: Arc<str> = plugin.name.into();
            let cancel = self.cancel.child_token();
            let dir = cache.join("derived").join(&plugin.id).join(&plugin.revision);
            runs.insert(plugin.id.clone(), Run { revision: plugin.revision, name: name.clone(), running: true, cancel: cancel.clone() });
            tokio::spawn(self.clone().execute(Job { root: host.root.clone(), dir, repo: repo.clone(), id: plugin.id, name, cancel }));
        }
        Ok(keys)
    }
    async fn execute(self: Arc<Self>, job: Job) {
        let (id, name, cancel) = (job.id.clone(), job.name.clone(), job.cancel.clone());
        if let Err(e) = self.extract(job).await && !cancel.is_cancelled() {
            eprintln!("repograph: 外掛 {id} 擷取文件內文失敗：{}", classify(e).2);
        }
        if let Some(run) = self.runs.lock().expect("extracts").get_mut(&id).filter(|r| Arc::ptr_eq(&r.name, &name)) {
            run.running = false;
        }
        FINISHED.fetch_add(1, Ordering::Relaxed);
    }
    async fn extract(&self, job: Job) -> Result<()> {
        let Job { root, dir, repo, id, name, cancel } = job;
        let scan = {
            let (dir, cancel, id) = (dir.clone(), cancel.clone(), id.clone());
            tokio::task::spawn_blocking(move || -> Result<_> {
                let prepared = Prepared::resolve(&root, &id, Point::Extractor, &runtime::capabilities())?;
                prepared.require_project_read()?;
                let section = prepared.manifest().extractor.as_ref().ok_or_else(runtime::invalid_reply)?;
                let limit = section.max_file_mb.map_or(u64::MAX, |mb| u64::from(mb) << 20);
                let mut cached = Vec::new();
                let mut pending = Vec::new();
                for f in repo.files.iter().filter(|f| !f.noise && f.size <= limit && !repo.settings.is_metadata(&f.path)
                    && section.extensions.iter().any(|e| e.eq_ignore_ascii_case(extension(&f.path)))) {
                    ensure!(!cancel.is_cancelled(), "擷取工作已取消。");
                    let Some(hash) = repo.hash(f) else { continue };
                    let sha = hash.to_string();
                    match fs::read(dir.join(format!("{sha}.json"))).map(|bytes| serde_json::from_slice::<Value>(&bytes)) {
                        Ok(Ok(mut item)) => cached.extend(excerpt(&mut item).map(|text| (f.path.clone(), text))),
                        Err(e) if e.kind() != ErrorKind::NotFound => return Err(e.into()),
                        _ => pending.push((f.path.clone(), sha)),
                    }
                }
                Ok((prepared, cached, pending))
            })
        };
        let (prepared, cached, pending) = scan.await??;
        self.merge(&name, &cancel, cached);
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
            let (dir, batch) = (dir.clone(), batch.to_vec());
            let texts = tokio::task::spawn_blocking(move || store(&dir, batch, rows)).await??;
            self.merge(&name, &cancel, texts);
            FINISHED.fetch_add(1, Ordering::Relaxed);
        }
        Ok(())
    }
    fn merge(&self, name: &Arc<str>, cancel: &CancellationToken, texts: Vec<(Arc<str>, String)>) {
        let mut map = self.texts.write().expect("extracts");
        if cancel.is_cancelled() { return; }
        for (path, text) in texts {
            map.entry(path).or_insert_with(|| ExtractedText { source: name.clone(), text });
        }
    }
}

fn excerpt(item: &mut Value) -> Option<String> {
    match item.get_mut("text_excerpt").map(Value::take) {
        Some(Value::String(text)) if !text.trim().is_empty() => Some(text),
        _ => None,
    }
}

fn store(dir: &Path, batch: Vec<(Arc<str>, String)>, rows: Vec<Value>) -> Result<Vec<(Arc<str>, String)>> {
    fs::create_dir_all(dir)?;
    let mut rows: HashMap<String, Value> = rows.into_iter().filter_map(|mut row| match row.as_object_mut()?.remove("path")? {
        Value::String(path) => Some((path, row)),
        _ => None,
    }).collect();
    let mut texts = Vec::new();
    for (path, sha) in batch {
        let mut item = rows.remove(path.as_ref()).unwrap_or(Value::Null);
        let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
        serde_json::to_writer(&mut tmp, &item)?;
        tmp.persist(dir.join(format!("{sha}.json")))?;
        texts.extend(excerpt(&mut item).map(|text| (path, text)));
    }
    Ok(texts)
}
