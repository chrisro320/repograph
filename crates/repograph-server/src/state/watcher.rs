use super::{App, Inner};
use notify::{
    Config, ErrorKind, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher,
    event::{AccessKind, AccessMode, ModifyKind},
};
use repograph_core::{config::ScanRules, paths::{below, relative_path, repo_key, same_path}, scan::IgnoreRules};
use serde::Serialize;
use std::{
    path::{Path, PathBuf},
    sync::{Arc, Weak},
    time::{Duration, Instant},
};
use tokio::{runtime::Handle, sync::watch, task::JoinHandle, time};

const DEBOUNCE: Duration = Duration::from_secs(1);
const BACKOFF: [Duration; 4] = [
    Duration::from_secs(5), Duration::from_secs(10),
    Duration::from_secs(30), Duration::from_secs(60),
];

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum WatchState {
    #[default]
    Active,
    Recovering,
    Paused,
}

#[derive(Clone, Default, Serialize)]
pub(super) struct WatchStatus {
    pub(super) state: WatchState,
    #[serde(serialize_with = "serialize_error")]
    error: Option<&'static str>,
    since: Option<String>,
    #[serde(skip)]
    epoch: u64,
}

fn serialize_error<S: serde::Serializer>(value: &Option<&'static str>, serializer: S) -> Result<S::Ok, S::Error> {
    value.map(|key| repograph_core::i18n::text(key, &[])).serialize(serializer)
}

impl WatchStatus {
    fn degrade(&mut self, state: WatchState, cause: &'static str) {
        self.state = state;
        self.error = Some(cause);
        self.since.get_or_insert_with(|| chrono::Utc::now().to_rfc3339());
    }
}

fn cause(error: &notify::Error) -> &'static str {
    match &error.kind {
        ErrorKind::PathNotFound => "server.message_124",
        ErrorKind::WatchNotFound => "server.message_125",
        ErrorKind::MaxFilesWatch => "server.message_126",
        ErrorKind::Io(e) if e.kind() == std::io::ErrorKind::PermissionDenied => "server.message_127",
        ErrorKind::Io(e) if e.kind() == std::io::ErrorKind::NotFound => "server.message_124",
        ErrorKind::Io(_) => "server.message_128",
        ErrorKind::InvalidConfig(_) => "server.message_129",
        ErrorKind::Generic(_) => "server.message_130",
    }
}

#[cfg(any(windows, test))]
fn directory_metadata_event(kind: EventKind, ordinary_directory: impl FnOnce() -> bool) -> bool {
    matches!(kind, EventKind::Modify(ModifyKind::Any)) && ordinary_directory()
}

#[cfg(windows)]
fn ordinary_directory(path: &Path) -> bool {
    use std::os::windows::fs::MetadataExt;
    use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

    std::fs::symlink_metadata(path).is_ok_and(|m| m.is_dir() && m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0)
}

fn same_watched_path(path: &Path, target: &Path, roots: Option<(&Path, &Path)>) -> bool {
    same_path(path, target) || roots.and_then(|(watched, indexed)| {
        relative_path(path, watched).zip(relative_path(target, indexed))
    }).is_some_and(|(path, target)| same_path(path, target))
}

pub(super) struct Events {
    app: Weak<Inner>,
    root: PathBuf,
    initial: ScanRules,
    initial_ignores: IgnoreRules,
    dirty: watch::Sender<(Instant, u64)>,
    runtime: Handle,
}

impl Events {
    pub(super) fn receive(&self, result: notify::Result<Event>) {
        let event = match result {
            Err(err) => return self.lost(cause(&err)),
            Ok(event) if event.need_rescan() => return self.lost("server.message_131"),
            Ok(event) => event,
        };
        if matches!(event.kind, EventKind::Remove(_) | EventKind::Modify(ModifyKind::Name(_)))
            && event.paths.iter().any(|path| same_path(path, &self.root))
        {
            return self.lost("server.message_132");
        }
        if !matches!(
            event.kind,
            EventKind::Any | EventKind::Create(_) | EventKind::Remove(_) | EventKind::Modify(_)
                | EventKind::Access(AccessKind::Close(AccessMode::Write))
        ) {
            return;
        }
        let Some(inner) = self.app.upgrade() else { return };
        let phase = inner.scan.borrow();
        let rules = phase.index.as_ref().map_or(&self.initial, |i| &i.repo.settings.config.scan);
        let catalog = &inner.catalog_path;
        let config = phase.index.as_ref().and_then(|i| i.repo.settings.path.as_deref());
        let roots = if cfg!(windows) {
            phase.index.as_ref().map(|i| (self.root.as_path(), i.repo.root.as_path()))
        } else { None };
        let mut config_event = false;
        let relevant = event.paths.iter().any(|path| {
            if config.is_some_and(|config| same_watched_path(path, config, roots)) {
                config_event = true;
                return false;
            }
            if same_watched_path(path, catalog, roots) || (path.parent().is_some_and(|parent| catalog.parent().into_iter().chain(config.and_then(|p| p.parent())).any(|p| same_watched_path(parent, p, roots)))
                && path.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with(".repograph-") && n.ends_with(".tmp"))) {
                return false;
            }
            let Some(rel) = relative_path(path, &self.root).and_then(repo_key) else { return false };
            let rel = rel.as_str();
            if same_path(std::path::Path::new(rel), std::path::Path::new(".git/info/exclude")) { return rules.gitignore; }
            if below(rel, ".repograph") || rules.excluded(rel) || (cfg!(windows) && repograph_core::paths::name(rel).eq_ignore_ascii_case(".catalog.lock")) { return false; }
            #[cfg(windows)]
            if directory_metadata_event(event.kind, || ordinary_directory(path)) {
                return false;
            }
            let watches = |ignores: &IgnoreRules, root: &std::path::Path| {
                if cfg!(target_os = "linux") { ignores.watches(path) }
                else { ignores.watches(&root.join(rel)) }
            };
            if let Some(index) = &phase.index {
                let repo = &index.repo;
                !repo.settings.is_metadata(rel) && (!rules.gitignore
                    || repo.file(rel).is_some() || repo.dirs.contains_key(rel) || watches(&repo.ignores, &repo.root))
            } else {
                !rules.gitignore || watches(&self.initial_ignores, &self.root)
            }
        });
        drop(phase);
        if relevant || config_event {
            self.dirty.send_modify(|(at, inventory)| {
                *at = Instant::now();
                *inventory += u64::from(relevant);
            });
        }
    }

    fn lost(&self, error: &'static str) {
        let Some(inner) = self.app.upgrade() else { return };
        let app = App(inner);
        app.0.scan.send_modify(|p| {
            p.watch.epoch += 1;
            p.watch.degrade(WatchState::Recovering, error);
        });
        let _runtime = self.runtime.enter();
        app.start_scan(None);
        app.0.recover_watch.send_modify(|_| {});
    }
}

struct NativeWatcher {
    inner: RecommendedWatcher,
    root: PathBuf,
}

impl Drop for NativeWatcher {
    fn drop(&mut self) {
        let _ = self.inner.unwatch(&self.root);
    }
}

fn attach(events: Arc<Events>) -> notify::Result<NativeWatcher> {
    let callback = events.clone();
    let mut watcher = RecommendedWatcher::new(
        move |event| callback.receive(event),
        Config::default().with_follow_symlinks(false),
    )?;
    watcher.watch(&events.root, RecursiveMode::Recursive)?;
    Ok(NativeWatcher {
        inner: watcher,
        root: events.root.clone(),
    })
}

impl App {
    pub(super) fn watch_files(&self, initial: &repograph_core::config::Config) {
        self.watch_files_with(initial, BACKOFF, attach);
    }

    pub(crate) fn manual_rescan(&self) {
        self.start_scan(None);
        if self.0.scan.borrow().watch.state != WatchState::Active {
            self.0.recover_watch.send_modify(|manual| *manual += 1);
        }
    }

    pub(super) fn watch_files_with<W, F>(
        &self, initial: &repograph_core::config::Config, backoff: [Duration; 4], attach: F,
    ) -> JoinHandle<()>
    where
        W: Send + 'static,
        F: Fn(Arc<Events>) -> notify::Result<W> + Clone + Send + 'static,
    {
        let app = Arc::downgrade(&self.0);
        let (dirty, changes) = watch::channel((Instant::now(), 0));
        debounce(app.clone(), changes);
        let events = Arc::new(Events {
            app: app.clone(), root: self.0.root.clone(), initial: initial.scan.clone(),
            initial_ignores: IgnoreRules::new(&self.0.root, initial),
            dirty, runtime: Handle::current(),
        });
        let mut wake = self.0.recover_watch.subscribe();
        let mut manual = *wake.borrow_and_update();
        let mut watcher = match attach(events.clone()) {
            Ok(watcher) => Some(watcher),
            Err(err) => {
                self.0.scan.send_modify(|p| p.watch.degrade(WatchState::Paused, cause(&err)));
                None
            }
        };
        tokio::spawn(async move {
            let mut failures = usize::from(watcher.is_none());
            loop {
                if failures == 0 {
                    if wake.changed().await.is_err() { return; }
                } else {
                    tokio::select! {
                        result = wake.wait_for(|count| *count != manual) => if result.is_err() { return; },
                        _ = time::sleep(backoff[failures - 1]) => {}
                    }
                }
                manual = *wake.borrow_and_update();
                let epoch = {
                    let Some(inner) = app.upgrade() else { return };
                    let phase = inner.scan.borrow();
                    if phase.watch.state == WatchState::Active { continue; }
                    phase.watch.epoch
                };
                failures = (failures + 1).min(backoff.len());
                let retired = watcher.take();
                let source = events.clone();
                let attach = attach.clone();
                let result = tokio::task::spawn_blocking(move || {
                    drop(retired);
                    attach(source).map_err(|e| cause(&e))
                }).await.unwrap_or(Err("server.message_133"));
                let Some(inner) = app.upgrade() else { return };
                let owner = App(inner);
                match result {
                    Err(error) => {
                        owner.0.scan.send_modify(|p| p.watch.degrade(WatchState::Paused, error));
                        continue;
                    }
                    Ok(new) => watcher = Some(new),
                }
                owner.0.scan.send_modify(|p| p.watch.state = WatchState::Recovering);
                let mut scans = owner.0.scan.subscribe();
                let generation = owner.scan_after(Instant::now(), None);
                drop(owner);
                if scans.wait_for(|p| p.completed >= generation || p.watch.epoch != epoch).await.is_err() {
                    return;
                }
                let Some(inner) = app.upgrade() else { return };
                inner.scan.send_if_modified(|p| {
                    if p.watch.epoch != epoch {
                        return false;
                    }
                    if p.last_succeeded < generation {
                        p.watch.degrade(WatchState::Recovering, "server.message_134");
                    } else {
                        p.watch = WatchStatus { epoch, ..Default::default() };
                        failures = 0;
                    }
                    true
                });
            }
        })
    }
}

fn debounce(app: Weak<Inner>, mut changes: watch::Receiver<(Instant, u64)>) {
    tokio::spawn(async move {
        let mut inventory_seen = 0;
        while changes.changed().await.is_ok() {
            let limit = time::Instant::now() + 2 * DEBOUNCE;
            loop {
                let now = time::Instant::now();
                if now >= limit {
                    break;
                }
                match time::timeout_at(limit.min(now + DEBOUNCE), changes.changed()).await {
                    Ok(Ok(())) => continue,
                    Ok(Err(_)) => return,
                    Err(_) => break,
                }
            }
            let Some(inner) = app.upgrade() else { break };
            let (change, inventory) = *changes.borrow_and_update();
            let owner = App(inner);
            if inventory == inventory_seen {
                let _gate = owner.0.taxonomy_gate.read().await;
                let snapshot = owner.0.scan.borrow().index.clone();
                if let Some(snapshot) = snapshot
                    && tokio::task::spawn_blocking(move || snapshot.repo.settings.project_file_matches(&snapshot.repo.root))
                        .await.unwrap_or(false)
                {
                    continue;
                }
            }
            inventory_seen = inventory;
            owner.scan_after(change, None);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use repograph_core::config::Settings;
    use std::fs;

    #[test]
    fn only_untyped_modification_of_an_ordinary_directory_is_metadata_only() {
        use notify::event::{CreateKind, DataChange, MetadataKind, RemoveKind, RenameMode};

        let modify = EventKind::Modify(ModifyKind::Any);
        assert!(directory_metadata_event(modify, || true));
        assert!(!directory_metadata_event(modify, || false));
        for kind in [
            EventKind::Any,
            EventKind::Create(CreateKind::Folder),
            EventKind::Remove(RemoveKind::Folder),
            EventKind::Modify(ModifyKind::Name(RenameMode::Both)),
            EventKind::Modify(ModifyKind::Data(DataChange::Content)),
            EventKind::Modify(ModifyKind::Metadata(MetadataKind::Permissions)),
        ] {
            assert!(!directory_metadata_event(kind, || true));
        }
    }

    #[test]
    fn watcher_matches_config_and_its_parent_across_root_aliases() {
        let watched = Path::new("/temp/RUNNER~1/project");
        let indexed = Path::new("/temp/runneradmin/project");
        let roots = Some((watched, indexed));
        assert!(same_watched_path(watched, indexed, roots));
        assert!(same_watched_path(&watched.join("repograph.toml"), &indexed.join("repograph.toml"), roots));
        assert!(!same_watched_path(&watched.join("other.toml"), &indexed.join("repograph.toml"), roots));
        assert!(!same_watched_path(&watched.join("repograph.toml"), &indexed.with_file_name("outside").join("repograph.toml"), roots));
    }

    #[tokio::test]
    async fn ignored_events_do_not_schedule_refresh() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path();
        fs::create_dir(root.join("nested")).unwrap();
        fs::write(root.join("nested/.gitignore"), "silent/\n*.log\n!keep.log").unwrap();
        let cfg = Settings::inferred(root).unwrap();
        let app = App::new(root.into(), None, None, 7878, true, &cfg, None).unwrap();
        let (dirty, mut changes) = watch::channel((Instant::now(), 0));
        let source = Events {
            app: Arc::downgrade(&app.0), root: root.into(), initial: cfg.config.scan.clone(),
            initial_ignores: IgnoreRules::new(root, &cfg.config), dirty, runtime: Handle::current(),
        };
        let event = |p: &str| source.receive(Ok(Event::new(EventKind::Any).add_path(root.join(p))));
        for indexed in [false, true] {
            if indexed { app.start_scan(None); app.index().await.unwrap(); }
            for p in ["nested/silent/deeper/new.txt", "nested/error.log", ".git/index"] {
                event(p);
                assert!(!changes.has_changed().unwrap(), "{p}");
            }
            for p in ["nested/keep.log", "nested/.gitignore", ".git/info/exclude"] {
                event(p);
                assert!(changes.has_changed().unwrap(), "{p}");
                changes.borrow_and_update();
            }
        }
    }
}
