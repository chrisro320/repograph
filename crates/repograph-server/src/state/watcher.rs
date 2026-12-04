use super::App;
use notify::{
    Config, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher,
    event::{AccessKind, AccessMode},
};
use repograph_core::{config::ScanRules, paths::below};
use std::{
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::{sync::watch, time};

const DEBOUNCE: Duration = Duration::from_secs(1);

impl App {
    /// Register before the first walk, on its blocking thread, so startup edits cannot fall in a gap.
    pub(super) fn watch_files(&self, initial: &ScanRules) {
        let root = self.0.root.clone();
        let catalog = self.0.catalog_path.clone();
        let phase = self.0.scan.subscribe();
        let initial = initial.clone();
        let (dirty, mut changes) = watch::channel(Instant::now());
        let notify = move |result: notify::Result<Event>| {
            let Ok(event) = result else { return };
            // In particular, our own scan, hygiene and preview reads are not changes.
            if !event.need_rescan() {
                if !matches!(
                    event.kind,
                    EventKind::Any | EventKind::Create(_) | EventKind::Remove(_) | EventKind::Modify(_)
                        | EventKind::Access(AccessKind::Close(AccessMode::Write))
                ) {
                    return;
                }
                let phase = phase.borrow();
                let rules = phase.index.as_ref()
                    .map_or(&initial, |i| &i.repo.settings.config.scan);
                if !event.paths.iter().any(|path| {
                    // Catalog writes are sampled by /api/meta, not by a repository walk.
                    if path == &catalog || (path.parent() == catalog.parent() && path.file_name()
                        .and_then(|n| n.to_str()).is_some_and(|n| n.starts_with(".repograph-") && n.ends_with(".tmp"))) {
                        return false;
                    }
                    path.strip_prefix(&root).ok().and_then(|p| p.to_str())
                        .is_some_and(|rel| !below(rel, ".repograph") && !rules.excluded(rel)
                            && !phase.index.as_ref().is_some_and(|i| i.repo.settings.is_metadata(rel)))
                }) {
                    return;
                }
            }
            dirty.send_replace(Instant::now());
        };
        let watcher = RecommendedWatcher::new(notify, Config::default().with_follow_symlinks(false))
            .and_then(|mut w| {
                w.watch(&self.0.root, RecursiveMode::Recursive)?;
                Ok(w)
            });
        match watcher {
            Ok(w) => {
                let _ = self.0.watcher.set(w);
            }
            Err(e) => {
                eprintln!("repograph: cannot watch {}: {e}; use manual rescan", self.0.root.display());
                return;
            }
        }
        // The router owns the watcher/sender. Its last drop closes this task too.
        let app = Arc::downgrade(&self.0);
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
                App(inner).scan_after(*changes.borrow_and_update(), None);
            }
        });
    }
}
