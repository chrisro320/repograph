use super::{App, Inner};
use notify::{
    Config, ErrorKind, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher,
    event::{AccessKind, AccessMode, ModifyKind},
};
use repograph_core::{config::ScanRules, paths::below};
use serde::Serialize;
use std::{
    path::PathBuf,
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
    error: Option<&'static str>,
    since: Option<String>,
    #[serde(skip)]
    epoch: u64,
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
        ErrorKind::PathNotFound => "找不到要監看的路徑。",
        ErrorKind::WatchNotFound => "系統已停止監看這個路徑。",
        ErrorKind::MaxFilesWatch => "已達系統可監看檔案的數量上限。",
        ErrorKind::Io(e) if e.kind() == std::io::ErrorKind::PermissionDenied => "沒有權限監看專案檔案。",
        ErrorKind::Io(e) if e.kind() == std::io::ErrorKind::NotFound => "找不到要監看的路徑。",
        ErrorKind::Io(_) => "無法讀取檔案系統的變更通知。",
        ErrorKind::InvalidConfig(_) => "系統不支援這項檔案監看設定。",
        ErrorKind::Generic(_) => "系統回報檔案監看異常。",
    }
}

pub(super) struct Events {
    app: Weak<Inner>,
    root: PathBuf,
    initial: ScanRules,
    dirty: watch::Sender<Instant>,
    runtime: Handle,
}

impl Events {
    pub(super) fn receive(&self, result: notify::Result<Event>) {
        let event = match result {
            Err(err) => return self.lost(cause(&err)),
            Ok(event) if event.need_rescan() => return self.lost("部分檔案變更未收到通知。"),
            Ok(event) => event,
        };
        if matches!(event.kind, EventKind::Remove(_) | EventKind::Modify(ModifyKind::Name(_)))
            && event.paths.contains(&self.root)
        {
            return self.lost("專案資料夾已移動或刪除。");
        }
        // In particular, our own scan, hygiene and preview reads are not changes.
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
        let relevant = event.paths.iter().any(|path| {
            // Catalog writes are sampled by /api/meta, not by a repository walk.
            if path == catalog || (path.parent() == catalog.parent() && path.file_name()
                .and_then(|n| n.to_str()).is_some_and(|n| n.starts_with(".repograph-") && n.ends_with(".tmp"))) {
                return false;
            }
            path.strip_prefix(&self.root).ok().and_then(|p| p.to_str())
                .is_some_and(|rel| !below(rel, ".repograph") && !rules.excluded(rel)
                    && !phase.index.as_ref().is_some_and(|i| i.repo.settings.is_metadata(rel)))
        });
        drop(phase);
        if relevant {
            self.dirty.send_replace(Instant::now());
        }
    }

    fn lost(&self, error: &'static str) {
        let Some(inner) = self.app.upgrade() else { return };
        let app = App(inner);
        app.0.scan.send_modify(|p| {
            p.watch.epoch += 1;
            p.watch.degrade(WatchState::Recovering, error);
        });
        // notify calls us on an OS thread. Lost events must bypass ordinary edit debouncing.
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
        // Wait for notify's inotify thread to release existing watches before a retry attaches.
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
    /// Register before the first walk, on its blocking thread, so startup edits cannot fall in a gap.
    pub(super) fn watch_files(&self, initial: &ScanRules) {
        self.watch_files_with(initial, BACKOFF, attach);
    }

    pub(crate) fn manual_rescan(&self) {
        self.start_scan(None);
        if self.0.scan.borrow().watch.state != WatchState::Active {
            self.0.recover_watch.send_modify(|manual| *manual += 1);
        }
    }

    pub(super) fn watch_files_with<W, F>(
        &self, initial: &ScanRules, backoff: [Duration; 4], attach: F,
    ) -> JoinHandle<()>
    where
        W: Send + 'static,
        F: Fn(Arc<Events>) -> notify::Result<W> + Clone + Send + 'static,
    {
        let app = Arc::downgrade(&self.0);
        let (dirty, changes) = watch::channel(Instant::now());
        debounce(app.clone(), changes);
        let events = Arc::new(Events {
            app: app.clone(), root: self.0.root.clone(), initial: initial.clone(),
            dirty, runtime: Handle::current(),
        });
        // Subscribe before attaching: even the first callback can report a lost event.
        let mut wake = self.0.recover_watch.subscribe();
        let mut manual = *wake.borrow_and_update();
        let mut watcher = match attach(events.clone()) {
            Ok(watcher) => Some(watcher),
            Err(err) => {
                self.0.scan.send_modify(|p| p.watch.degrade(WatchState::Paused, cause(&err)));
                None
            }
        };
        // The supervisor owns the replaceable OS handle, never the App while waiting.
        // A failed startup arms the first retry immediately; dropping Inner closes `wake`.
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
                // Count failures until an entire attachment and verification succeeds. A native
                // fault on every attachment must not turn backoff into a tight retry loop.
                failures = (failures + 1).min(backoff.len());
                let retired = watcher.take();
                let source = events.clone();
                let attach = attach.clone();
                let result = tokio::task::spawn_blocking(move || {
                    drop(retired); // release OS resources before retrying a watch-limit failure
                    attach(source).map_err(|e| cause(&e))
                }).await.unwrap_or(Err("系統無法啟動檔案監看服務。"));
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
                    // A queued follow-up may already be running or may have failed after
                    // reconciliation succeeded. Require any post-attach scan to succeed in this epoch.
                    if p.last_succeeded < generation {
                        p.watch.degrade(WatchState::Recovering, "已重新連接檔案監看，但專案掃描未成功。");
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

fn debounce(app: Weak<Inner>, mut changes: watch::Receiver<Instant>) {
    tokio::spawn(async move {
        while changes.changed().await.is_ok() {
            // Wait for quiet, but keep publishing even under continuous writes.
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
            let change = *changes.borrow_and_update();
            App(inner).scan_after(change, None);
        }
    });
}
