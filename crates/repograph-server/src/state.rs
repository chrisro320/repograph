pub(crate) mod impacts;
mod watcher;
use crate::error::{Fault, ok};
use anyhow::Result;
use axum::{http::StatusCode, response::Response};
use repograph_core::{
    api::{CatalogFile, ConfigSource, FileKind, Hygiene, JobState},
    catalog::{CatalogClock, CatalogStore, UndoHistory},
    config::{PackChoiceStore, Settings},
    error::invalid,
    hygiene::HygieneJob,
    index::Index,
    thumbs::{
        Thumbnails, cache,
        fingerprints::{FingerprintJob, FingerprintWorker},
    },
};
use serde::Serialize;
use serde_json::json;
use std::{
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering::Relaxed},
    },
    time::{Duration, Instant},
};
use tokio::sync::watch;
#[derive(Clone, Serialize)]
struct ScanStatus {
    state: JobState,
    version: u64,
    carried: usize,
    files: usize,
    bytes: u64,
    duration_ms: Option<u128>,
    completed_at: Option<String>,
    error: Option<String>,
}
#[derive(Clone)]
pub(crate) struct Generation {
    pub index: Index,
    pub hygiene: Arc<HygieneJob>,
    pub checks: Arc<crate::checks::Checks>,
    pub extracts: Arc<crate::extracts::Extracts>,
    pub fingerprints: Arc<FingerprintJob>,
    pub(crate) impacts: Arc<impacts::Impacts>,
    customization: Arc<Customization>,
}
impl std::ops::Deref for Generation {
    type Target = Index;
    fn deref(&self) -> &Index {
        &self.index
    }
}
#[derive(Clone)]
struct Phase {
    status: ScanStatus,
    watch: watcher::WatchStatus,
    index: Option<Arc<Generation>>,
    pending: bool,
    started: Instant,
    completed: u64,
    last_succeeded: u64,
    last_failed: u64,
}
#[derive(Clone)]
pub(crate) struct App(pub(crate) Arc<Inner>);
pub(crate) struct Inner {
    root: PathBuf,
    name: String,
    initial_project_name: Option<String>,
    external: Mutex<Option<PathBuf>>,
    config_source: ConfigSource,
    config_path: Option<PathBuf>,
    initial_customization: Customization,
    catalog_override: Option<PathBuf>,
    catalog_path: PathBuf,
    catalog_clock: Mutex<CatalogClock>,
    pub(crate) asset_pages: repograph_core::assets::PageCache,
    pub(crate) thumbs: Thumbnails,
    fingerprinter: FingerprintWorker,
    pub(crate) cache_dir: PathBuf,
    pub(crate) port: u16,
    pub(crate) read_only: bool,
    history: Arc<UndoHistory>,
    pub(crate) plugins: Arc<crate::plugins::Host>,
    pub(crate) plans: crate::changes::Plans,
    pub(crate) sessions: Arc<crate::plugins::runtime::Sessions>,
    pub(crate) topics: crate::topics::Topics,
    pub(crate) judge: crate::judge::Judge,
    pub(crate) judging: crate::routes::judging::Jobs,
    pub(crate) drift: Arc<crate::routes::drift::Job>,
    pub(crate) taxonomy_gate: Arc<tokio::sync::RwLock<()>>,
    scan: watch::Sender<Phase>,
    recover_watch: watch::Sender<u64>,
    session: String,
    switchable: AtomicBool,
    closed: AtomicBool,
}
#[derive(Serialize)]
struct Customization {
    packs: Vec<repograph_core::api::PackInfo>,
    review_fields: Vec<repograph_core::api::ReviewField>,
    set_roles: Vec<repograph_core::api::Label>,
    reference_patterns: Vec<repograph_core::api::Label>,
    planning: repograph_core::config::Planning,
}
impl Customization {
    fn from_settings(s: &Settings) -> Self {
        Self {
            packs: s.packs.clone(),
            review_fields: s.config.review.fields.clone(),
            planning: s.config.planning.clone(),
            set_roles: s.config.sets.role_definitions(),
            reference_patterns: s
                .config
                .references
                .patterns
                .iter()
                .map(|p| repograph_core::api::Label {
                    id: p.id.to_string(),
                    label: p.label.clone(),
                })
                .collect(),
        }
    }
}
impl App {
    pub(crate) fn new(
        root: PathBuf,
        config: Option<&Path>,
        catalog: Option<&Path>,
        port: u16,
        read_only: bool,
        settings: &Settings,
        judge: Option<&str>,
    ) -> Result<Self> {
        let name = root
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("repo")
            .to_string();
        let cache_dir = cache::location(&root)?;
        let (scan, _) = watch::channel(Phase {
            index: None,
            pending: false,
            started: Instant::now(),
            completed: 0,
            last_succeeded: 0,
            last_failed: 0,
            watch: Default::default(),
            status: ScanStatus {
                state: JobState::Pending,
                version: 0,
                carried: 0,
                files: 0,
                bytes: 0,
                duration_ms: None,
                completed_at: None,
                error: None,
            },
        });
        let catalog_override = catalog.map(std::path::absolute).transpose()?;
        let catalog_path = catalog_override
            .clone()
            .unwrap_or_else(|| root.join(".repograph/catalog.json"));
        Ok(Self(Arc::new(Inner {
            history: Arc::new(UndoHistory::new(&root, settings.path.as_deref())?),
            plugins: Arc::new(crate::plugins::Host::new(&root)?),
            plans: Default::default(),
            sessions: crate::plugins::runtime::Sessions::new(&root)?,
            topics: crate::topics::Topics::new(&root)?,
            judge: crate::judge::Judge::new(judge)?,
            judging: crate::routes::judging::Jobs::new(&root)?,
            drift: Arc::default(),
            taxonomy_gate: Default::default(),
            root,
            initial_project_name: (settings.config.project.name != name)
                .then(|| settings.config.project.name.clone()),
            name,
            external: Mutex::new(config.map(Path::to_owned)),
            config_source: settings.source,
            config_path: settings.path.clone(),
            initial_customization: Customization::from_settings(settings),
            catalog_override,
            catalog_path,
            catalog_clock: Default::default(),
            asset_pages: Default::default(),
            thumbs: Thumbnails::new()?,
            fingerprinter: FingerprintWorker::new()?,
            cache_dir,
            port,
            read_only,
            scan,
            recover_watch: watch::channel(0).0,
            session: uuid::Uuid::new_v4().to_string(),
            switchable: AtomicBool::new(false),
            closed: AtomicBool::new(false),
        })))
    }

    pub(crate) fn session(&self) -> &str {
        &self.0.session
    }
    pub(crate) fn allow_switching(&self) {
        self.0.switchable.store(true, Relaxed);
    }
    fn closed(&self) -> bool {
        self.0.closed.load(Relaxed)
    }
    pub(crate) fn close(&self) {
        if self.0.closed.swap(true, Relaxed) {
            return;
        }
        self.0.judging.stop();
        self.0.drift.stop();
        if let Some(current) = self.0.scan.borrow().index.clone() {
            current.impacts.cancel();
            current.hygiene.cancel();
            current.checks.cancel();
            current.extracts.cancel();
            current.fingerprints.cancel();
        }
    }
    pub(crate) async fn retire(&self) {
        self.close();
        self.0.sessions.close_all().await;
    }

    pub(crate) fn read_catalog(&self, i: &Index) -> Result<(String, Arc<CatalogFile>)> {
        let store = self.external_writer(i)?;
        self.0.catalog_clock.lock().expect("catalog clock").read(&store)
    }
    pub(crate) fn catalog(&self, i: &Index) -> Result<CatalogStore> {
        Ok(self
            .external_writer(i)?
            .with_history(self.0.history.clone()))
    }
    pub(crate) fn external_writer(&self, i: &Index) -> Result<CatalogStore> {
        CatalogStore::new(
            &self.0.root,
            &i.repo.settings.config.scan,
            self.0.catalog_override.as_deref(),
        )
    }
    fn external(&self) -> Option<PathBuf> {
        self.0.external.lock().expect("project config").clone()
    }
    pub(crate) fn config_home(&self) -> Option<PathBuf> {
        repograph_core::config::companion_config(&self.0.root, self.0.catalog_override.as_deref())
    }
    pub(crate) fn create_config(&self, i: &Index, in_repo: bool) -> Result<PathBuf> {
        if !self.catalog_writable() {
            return Err(Fault(StatusCode::FORBIDDEN, "read_only", repograph_core::tr!("server.message_005").into()).into());
        }
        if i.repo.settings.path.is_some() {
            return Err(repograph_core::error::conflict(repograph_core::tr!("server.message_006")));
        }
        let path = if in_repo {
            self.0.root.join("repograph.toml")
        } else {
            self.config_home()
                .ok_or_else(|| invalid(repograph_core::tr!("server.message_007")))?
        };
        if !in_repo {
            cache::ensure_outside(&self.0.root, &path)?;
            std::fs::create_dir_all(path.parent().expect("config directory"))?;
        }
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(file) => file.sync_all()?,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                return Err(repograph_core::error::conflict(repograph_core::tr!("server.message_008", arg0 = path.display())));
            }
            Err(e) => return Err(e.into()),
        }
        self.0.history.adopt(&self.0.root, &path)?;
        if !in_repo {
            *self.0.external.lock().expect("project config") = Some(path.clone());
        }
        Ok(path)
    }
    pub(crate) async fn ensure_config(&self) -> Result<Arc<Generation>> {
        let i = self.index().await?;
        if i.repo.settings.path.is_some() || !self.catalog_writable() {
            return Ok(i);
        }
        let (app, in_repo) = (self.clone(), self.config_home().is_none());
        let created = tokio::task::spawn_blocking(move || app.create_config(&i, in_repo)).await?;
        self.refresh_after_move().await;
        let next = self.index().await?;
        match created {
            Err(e) if next.repo.settings.path.is_none() => Err(e),
            _ => Ok(next),
        }
    }
    fn cleanup_settings_for_scan(&self) -> Result<Settings> {
        Settings::load(&self.0.root, self.external().as_deref())?
            .with_catalog(&self.0.root, self.0.catalog_override.as_deref())
    }
    pub(crate) fn cleanup_settings(&self) -> Result<(Settings, CatalogStore)> {
        let cfg = self.cleanup_settings_for_scan()?;
        let store = CatalogStore::new(
            &self.0.root,
            &cfg.config.scan,
            self.0.catalog_override.as_deref(),
        )?;
        Ok((cfg, store.with_history(self.0.history.clone())))
    }
    pub(crate) fn choose_pack(&self, name: &str, choice: Option<bool>) -> Result<()> {
        let store = PackChoiceStore::for_project(&self.0.root)?
            .ok_or_else(|| invalid(repograph_core::tr!("server.message_009")))?;
        let mut choices = store.read()?;
        match choice {
            Some(on) => choices.insert(name.to_owned(), on),
            None => choices.remove(name),
        };
        Settings::load_choosing(&self.0.root, self.external().as_deref(), choices)
            .map_err(|e| invalid(repograph_core::tr!("server.message_010", e = format!("{e:#}"))))?;
        store.set(name, choice)
    }
    pub(crate) fn install_pack(&self, text: &str, replace: bool) -> Result<repograph_core::config::Installed> {
        let packs = repograph_core::config::UserPacks::open()?;
        let installed = packs.install(text, replace)?;
        if let Err(e) = Settings::load(&self.0.root, self.external().as_deref()) {
            match &installed.previous {
                Some(previous) => drop(packs.install(previous, true)?),
                None => drop(packs.remove(&installed.info.name)?),
            }
            return Err(invalid(repograph_core::tr!("server.message_010", e = format!("{e:#}"))));
        }
        Ok(installed)
    }
    pub(crate) fn remove_pack(&self, name: &str) -> Result<String> {
        let packs = repograph_core::config::UserPacks::open()?;
        let text = packs.remove(name)?;
        if let Err(e) = Settings::load(&self.0.root, self.external().as_deref()) {
            packs.install(&text, true)?;
            return Err(invalid(repograph_core::tr!("server.message_011", name = name, e = format!("{e:#}"))));
        }
        Ok(text)
    }
    pub(crate) async fn refresh_after_move(&self) {
        let mut rx = self.0.scan.subscribe();
        let generation = self.start_scan(None);
        let _ = rx.wait_for(|p| p.completed >= generation).await;
    }
    pub(crate) fn start_scan(&self, initial: Option<Settings>) -> u64 {
        self.scan_after(Instant::now(), initial)
    }

    fn scan_after(&self, change: Instant, initial: Option<Settings>) -> u64 {
        if self.closed() {
            return self.0.scan.borrow().completed;
        }
        let mut generation = 0;
        let mut launch = false;
        self.0.scan.send_if_modified(|phase| {
            let running = phase.status.state == JobState::Running;
            generation = phase.completed + u64::from(running);
            if change < phase.started {
                return false;
            }
            generation += 1;
            if running {
                return !std::mem::replace(&mut phase.pending, true);
            }
            phase.started = Instant::now();
            phase.status.state = JobState::Running;
            phase.status.error = None;
            launch = true;
            true
        });
        if !launch {
            return generation;
        }
        let app = self.clone();
        tokio::spawn(async move {
            let mut initial = initial;
            loop {
                if app.closed() {
                    break;
                }
                let base = app.0.scan.borrow().index.clone();
                let started = Instant::now();
                let worker = app.clone();
                let cfg = initial.take();
                let previous = base.clone();
                let result = tokio::task::spawn_blocking(move || {
                    let cfg = match cfg {
                        Some(s) => {
                            worker.watch_files(&s.config);
                            if !worker.0.read_only {
                                worker.watch_folder_proposals();
                            }
                            s
                        }
                        None => worker.cleanup_settings_for_scan()?,
                    };
                    Index::build_with_previous(worker.0.root.clone(), cfg, previous.as_ref().map(|old| &old.index))
                })
                .await
                .map_err(anyhow::Error::from)
                .and_then(|r| r);
                let _gate = app.0.taxonomy_gate.read().await;
                if base
                    .as_ref()
                    .is_some_and(|old| !Arc::ptr_eq(&old.repo, &app.current_index().repo))
                {
                    continue;
                }
                let worker = app.clone();
                let result = tokio::task::spawn_blocking(move || -> Result<_> {
                    let mut index = result?;
                    let previous = base.as_ref().map(|old| old.repo.as_ref());
                    if let Some(old) = previous {
                        index.repo.reuse_hashes(old);
                    }
                    let extracts = if let Some(old) = &base {
                        let (extracts, kept) = old.extracts.carry(&worker, &old.repo, &index.repo);
                        if !kept.is_empty() { index = index.with_contributions(kept); }
                        extracts
                    } else { Default::default() };
                    let carried = if worker.catalog_writable() {
                        worker
                            .external_writer(&index)?
                            .reconcile(&index, previous)?
                    } else {
                        0
                    };
                    let hygiene = HygieneJob::start(index.repo.clone(), index.refs.clone())?;
                    let customization = Customization::from_settings(&index.repo.settings);
                    let fingerprints = worker
                        .0
                        .fingerprinter
                        .start(index.repo.clone(), worker.0.cache_dir.clone());
                    Ok((
                        Generation {
                            index,
                            hygiene: Arc::new(hygiene),
                            checks: Arc::default(),
                            extracts: Arc::new(extracts),
                            fingerprints: Arc::new(fingerprints),
                            impacts: Arc::default(),
                            customization: Arc::new(customization),
                        },
                        carried,
                    ))
                })
                .await
                .map_err(anyhow::Error::from)
                .and_then(|r| r);
                let mut retired = None;
                let mut again = false;
                app.0.scan.send_modify(|p| {
                    p.completed += 1;
                    p.status.duration_ms = Some(started.elapsed().as_millis());
                    match result {
                        Ok((idx, carried)) => {
                            p.last_succeeded = p.completed;
                            p.status.carried = carried;
                            p.status.version += 1;
                            p.status.files = idx.repo.files.len();
                            p.status.bytes = idx.repo.dirs[""].bytes;
                            p.status.error = None;
                            p.status.completed_at = Some(chrono::Utc::now().to_rfc3339());
                            p.status.state = JobState::Ready;
                            let generation = Arc::new(idx);
                            app.0.drift.start(&generation.index);
                            impacts::Impacts::start(app.clone(), generation.clone());
                            let prewarm = generation.clone();
                            let _ = std::thread::Builder::new()
                                .name("repograph-covers".into())
                                .spawn(move || prewarm.index.prewarm_cover_scores());
                            let thumbs = app.clone();
                            let warm = generation.clone();
                            let _ = std::thread::Builder::new()
                                .name("repograph-thumbs".into())
                                .spawn(move || thumbs.warm_thumbnails(&warm));
                            let extractor = app.clone();
                            let scanning = generation.clone();
                            tokio::task::spawn_blocking(move || {
                                if let Err(e) = scanning.extracts.poll(&extractor, &scanning.repo) {
                                    eprintln!("{}", repograph_core::tr!("server.message_012", e = format!("{e:#}")));
                                }
                            });
                            retired = p.index.replace(generation);
                        }
                        Err(e) => {
                            p.last_failed = p.completed;
                            p.status.error = Some(format!("{e:#}"));
                            p.status.state = JobState::Error;
                        }
                    }
                    again = std::mem::take(&mut p.pending);
                    if again {
                        p.started = Instant::now();
                        p.status.state = JobState::Running;
                        p.status.error = None;
                    }
                });
                if let Some(old) = retired {
                    old.impacts.cancel();
                    old.hygiene.cancel();
                    old.checks.cancel();
                    old.extracts.cancel();
                    old.fingerprints.cancel();
                }
                if !again {
                    break;
                }
            }
        });
        generation
    }
    fn watch_folder_proposals(&self) {
        let weak = Arc::downgrade(&self.0);
        tokio::spawn(async move {
            let mut checked = String::new();
            loop {
                tokio::time::sleep(Duration::from_secs(2)).await;
                let Some(inner) = weak.upgrade() else { break };
                if inner.closed.load(Relaxed) {
                    break;
                }
                checked = tokio::task::spawn_blocking(move || {
                    if let Err(e) = App(inner).refresh_folder_proposals(&mut checked) {
                        eprintln!("{}", repograph_core::tr!("server.message_013", e = format!("{e:#}")));
                    }
                    checked
                }).await.expect("folder proposal worker");
            }
        });
    }
    fn refresh_folder_proposals(&self, checked: &mut String) -> Result<()> {
        let Some(i) = self.0.scan.borrow().index.clone() else { return Ok(()) };
        let store = self.external_writer(&i)?;
        if self.0.catalog_clock.lock().expect("catalog clock").sample(&store)?.1 != checked
            && self.catalog_writable()
        {
            let _gate = self.0.taxonomy_gate.blocking_write();
            let current = self.current_index();
            *checked = store.patch(None, |c| repograph_core::sets::propose_folders(&current, c))?.0;
        }
        Ok(())
    }
    pub(crate) async fn ready(&self) -> Result<Arc<Generation>> {
        let mut rx = self.0.scan.subscribe();
        loop {
            {
                let phase = rx.borrow_and_update();
                if let Some(i) = &phase.index {
                    return Ok(i.clone());
                }
                if let Some(e) = &phase.status.error {
                    return Err(anyhow::anyhow!("scan failed: {e}"));
                }
            }
            rx.changed().await?;
        }
    }
    pub(crate) async fn index(&self) -> Result<Arc<Generation>> {
        tokio::time::timeout(Duration::from_secs(30), self.ready())
            .await
            .map_err(|_| {
                Fault(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "scanning",
                    "initial scan still running".into(),
                )
            })?
    }
    pub(crate) fn current_index(&self) -> Arc<Generation> {
        self.0
            .scan
            .borrow()
            .index
            .clone()
            .expect("initial scan ready")
    }
    fn warm_thumbnails(&self, generation: &Generation) {
        let repo = &generation.index.repo;
        let mut files: Vec<_> = repo
            .files
            .iter()
            .filter(|f| matches!(f.kind, FileKind::Image | FileKind::Video) && !f.noise)
            .collect();
        files.sort_by_key(|f| std::cmp::Reverse(f.mtime));
        for f in files {
            let current = self.0.scan.borrow().index.as_ref().map(|g| g.index.repo.clone());
            if self.closed() || !current.is_some_and(|current| Arc::ptr_eq(&current, repo)) {
                return;
            }
            let _ = self.0.thumbs.get(repo, &self.0.cache_dir, &f.path, 320);
        }
    }
    pub(crate) fn update_contribution(&self, owner: &Arc<crate::extracts::Extracts>, id: &str,
        data: Option<Arc<repograph_core::refs::extracted::Contribution>>) {
        let base = self.current_index();
        if !Arc::ptr_eq(owner, &base.extracts) { return; }
        let mut plugins = (*base.contributions).clone();
        let has_edges = |p: &repograph_core::refs::extracted::Contribution| p.files.values().any(|f| !f.refs.is_empty());
        let graph_changed = data.as_deref().is_some_and(has_edges)
            || plugins.get(id).is_some_and(|p| has_edges(p));
        match data {
            Some(p) => { plugins.insert(id.to_owned(), p); }
            None if plugins.remove(id).is_none() => return,
            None => {}
        }
        let (refs, partition, contributions, symbols) = if graph_changed {
            let next = base.with_contributions(plugins);
            base.hygiene.refresh_refs(&base.repo, &next.refs);
            (next.refs, next.partition, next.contributions, next.symbols)
        } else {
            let symbols = Arc::new(repograph_core::search::Symbols::build(&plugins));
            (base.refs.clone(), base.partition.clone(), Arc::new(plugins), symbols)
        };
        self.0.scan.send_if_modified(|p| {
            let Some(generation) = p.index.as_mut().filter(|g| Arc::ptr_eq(owner, &g.extracts)) else { return false; };
            let g = Arc::make_mut(generation);
            if graph_changed {
                g.index.partition = if Arc::ptr_eq(&base.repo, &g.repo) { partition } else {
                    Arc::new(repograph_core::graph::Partition::new(g.repo.clone(), refs.clone()))
                };
            }
            g.index.refs = refs;
            g.index.contributions = contributions;
            g.index.symbols = symbols;
            self.0.drift.start(&g.index);
            p.status.version += u64::from(graph_changed);
            true
        });
    }
    pub(crate) fn publish_config(&self, mut index: Index) {
        self.0.scan.send_modify(|p| {
            let generation = Arc::make_mut(p.index.as_mut().expect("config edit requires a published index"));
            if !Arc::ptr_eq(&generation.refs, &index.refs) {
                index.refs = generation.refs.clone();
                index.partition = Arc::new(repograph_core::graph::Partition::new(index.repo.clone(), index.refs.clone()));
            }
            index.contributions = generation.contributions.clone();
            index.symbols = generation.symbols.clone();
            generation.index = index;
        });
    }
    pub(crate) fn config_writable(&self, path: Option<&Path>) -> bool {
        path.is_some_and(|p| p.is_file() && crate::security::access::catalog_writable(p))
    }
    pub(crate) fn catalog_writable(&self) -> bool {
        !self.0.read_only && crate::security::access::catalog_writable(&self.0.catalog_path)
    }
    fn phase(&self) -> Phase {
        self.0.scan.borrow().clone()
    }
    pub(crate) async fn meta(&self) -> Response {
        let phase = self.phase();
        let app = self.clone();
        tokio::task::spawn_blocking(move || app.meta_for(phase))
            .await
            .expect("meta worker")
    }
    fn meta_for(&self, phase: Phase) -> Response {
        let idx = phase.index.as_deref();
        let project_name = idx.map_or_else(
            || self.0.initial_project_name.as_deref().unwrap_or(&self.0.name),
            |i| i.repo.settings.config.project.name.as_str(),
        );
        let customization = idx.map_or(&self.0.initial_customization, |i| &i.customization);
        let hygiene = idx
            .map(|x| x.hygiene.snapshot().progress)
            .unwrap_or_else(|| Hygiene::default().progress);
        let checks = json!({"running":idx.is_some_and(|i| i.checks.running()),"finished":crate::checks::finished(),
            "plugins":crate::checks::enabled(&self.0.plugins.registry, repograph_core::plugins::Point::Check).map(|list| list.into_iter().map(|p| format!("{}:{}", p.id, p.revision)).collect()).unwrap_or_else(|_| Vec::new())});
        let extract_plugins = idx.map(|i| {
            let _ = i.extracts.poll(self, &i.repo);
            i.extracts.plugins()
        }).unwrap_or_default();
        let extracts = json!({"running":idx.is_some_and(|i| i.extracts.running()),"finished":crate::extracts::finished(),"plugins":extract_plugins});
        let panels = crate::panels::available(self).unwrap_or_else(|_| Vec::new());
        let previewers = crate::previews::available(self).unwrap_or_else(|_| Vec::new());
        let file_actions = crate::changes::file_actions(self).unwrap_or_else(|_| Vec::new());
        let importers = crate::changes::importers(self).unwrap_or_else(|_| Vec::new());
        let assistants = self.0.plugins.registry.assistants().unwrap_or_else(|_| Vec::new());
        let store = idx.and_then(|i| self.external_writer(i).ok());
        let writable = self.catalog_writable() && (idx.is_none() || store.is_some());
        let mut clock = self.0.catalog_clock.lock().expect("catalog clock");
        let version = clock.version();
        let (version, revision) = store.as_ref().and_then(|s| clock.sample(s).ok())
            .map_or((version, None), |(v, r)| (v, Some(r)));
        ok(
            &json!({"version":env!("CARGO_PKG_VERSION"),"build_commit":option_env!("REPOGRAPH_BUILD_COMMIT"),
          "build_dirty":option_env!("REPOGRAPH_BUILD_DIRTY").map(|dirty| dirty == "true"),"build_date":env!("REPOGRAPH_BUILD_DATE"),
          "repo_root":self.0.root,"repo_name":self.0.name,"read_only":self.0.read_only,"project_session":self.0.session,"switchable":self.0.switchable.load(Relaxed),
          "project_name":if project_name.trim().is_empty() { &self.0.name } else { project_name.trim() },
          "config_source":idx.map_or(self.0.config_source,|x|x.repo.settings.source),"config_path":idx.map_or(&self.0.config_path,|x|&x.repo.settings.path),"catalog_path":self.0.catalog_path,
          "catalog_version":version,"catalog_revision":revision,
          "composition":idx.map(|i|i.repo.composition),
          "linked_media":idx.map_or(&[][..], |i| i.repo.linked_media.as_slice()),
          "set_roles":customization.set_roles,
          "packs":customization.packs,"review_fields":customization.review_fields,"reference_patterns":customization.reference_patterns,
          "planning":customization.planning,
          "judging":self.0.judge.features(&self.0.plugins.registry), "taxonomy_editable":writable && self.config_writable(idx.map_or(self.0.config_path.as_deref(), |i| i.repo.settings.path.as_deref())), "judge":self.0.judge.available(&self.0.plugins.registry),
          "config_creatable":writable && idx.is_some_and(|i| i.repo.settings.path.is_none()),"config_home":self.config_home(),
          "catalog_writable":writable,"cache_dir":self.0.cache_dir,"scan":phase.status,"watch":phase.watch,"hygiene":hygiene,"checks":checks,"extracts":extracts,"panels":panels,"previewers":previewers,"file_actions":file_actions,"importers":importers,"assistants":assistants,"git_available":idx.map_or_else(||self.0.root.join(".git").exists(),|i|i.repo.git_available)}),
        )
    }
}
#[cfg(test)]
mod tests;
