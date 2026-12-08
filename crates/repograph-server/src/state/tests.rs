use super::*;
use axum::{body::to_bytes, extract::State};
use std::sync::{Weak, atomic::{AtomicBool, AtomicUsize, Ordering}};
use watcher::{Events, WatchState};
fn fixture() -> (tempfile::TempDir, App, Settings) {
    let d = tempfile::tempdir().unwrap();
    let cfg = Settings::inferred(d.path()).unwrap();
    let app = App::new(d.path().to_owned(), None, None, 7878, true, &cfg, None).unwrap();
    (d, app, cfg)
}
#[test]
fn failed_refresh_serves_last_good_generation() {
    let (d, app, cfg) = fixture();
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            app.start_scan(Some(cfg));
            let original = app.index().await.unwrap();
            let verified = app.phase().status.completed_at.unwrap();
            std::fs::write(d.path().join("repograph.toml"), "[[").unwrap();
            let mut rx = app.0.scan.subscribe();
            app.start_scan(None);
            assert!(Arc::ptr_eq(&original, &app.index().await.unwrap()));
            rx.wait_for(|p| p.status.state == JobState::Error)
                .await
                .unwrap();
            assert!(Arc::ptr_eq(&original, &app.index().await.unwrap()));
            assert_eq!(app.phase().status.version, 1);
            assert_eq!(app.phase().status.completed_at.as_deref(), Some(verified.as_str()));
        });
}
#[test]
fn rescan_burst_records_one_followup() {
    let (d, app, cfg) = fixture();
    std::fs::write(d.path().join("repograph.toml"), "[[").unwrap();
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            app.start_scan(Some(cfg));
            app.start_scan(None);
            app.start_scan(None);
            assert!(app.0.scan.borrow().pending);
            let mut rx = app.0.scan.subscribe();
            tokio::time::timeout(
                Duration::from_secs(3),
                rx.wait_for(|p| p.status.state == JobState::Error),
            )
            .await
            .unwrap()
            .unwrap();
            let p = app.phase();
            assert!(!p.pending && p.index.is_some());
            assert_eq!(p.completed, 2);
            assert_eq!(p.status.version, 1, "a failed follow-up did not publish");
        });
}
#[test]
fn meta_snapshot_does_not_hold_the_publication_lock() {
    let (_d, app, _) = fixture();
    let original = app.phase();
    app.0.scan.send_modify(|p| p.status.files = 42);
    assert_eq!(original.status.files, 0);
    assert_eq!(app.phase().status.files, 42);
}
#[test]
fn default_catalog_uses_current_rules_and_override_is_independent() {
    let (d, app, first) = fixture();
    let i = Index::build(d.path().into(), first).unwrap();
    assert!(app.catalog(&i).is_ok());
    std::fs::write(
        d.path().join("repograph.toml"),
        "[scan]\nexclude=['.repograph']\n",
    )
    .unwrap();
    let second = Settings::load(d.path(), None).unwrap();
    let external = tempfile::tempdir().unwrap();
    let override_path = external.path().join("catalog.json");
    let with_override = App::new(
        d.path().into(),
        None,
        Some(&override_path),
        7878,
        false,
        &second,
        None,
    )
    .unwrap();
    let j = Index::build(d.path().into(), second).unwrap();
    assert!(app.catalog(&j).is_err());
    assert_eq!(with_override.catalog(&j).unwrap().path, override_path);
}

struct Attached(Arc<Events>);

#[derive(Default)]
struct Platform {
    available: AtomicBool,
    attached: Mutex<Weak<Attached>>,
}

impl Platform {
    fn start(self: &Arc<Self>, app: &App, cfg: &Settings, retry: Duration) -> tokio::task::JoinHandle<()> {
        let platform = self.clone();
        app.watch_files_with(&cfg.config.scan, [retry; 4], move |events| {
            if !platform.available.load(Ordering::Relaxed) {
                return Err(notify::Error::path_not_found());
            }
            let guard = Arc::new(Attached(events));
            *platform.attached.lock().unwrap() = Arc::downgrade(&guard);
            Ok(guard)
        })
    }
}

async fn phase_when(app: &App, predicate: impl FnMut(&Phase) -> bool) -> Phase {
    let mut phases = app.0.scan.subscribe();
    tokio::time::timeout(Duration::from_secs(3), phases.wait_for(predicate))
        .await.unwrap().unwrap().clone()
}

async fn meta_json(app: &App) -> serde_json::Value {
    let response = crate::routes::meta::get(State(app.clone())).await;
    assert_eq!(response.status(), StatusCode::OK);
    serde_json::from_slice(&to_bytes(response.into_body(), 65_536).await.unwrap()).unwrap()
}

const MANUAL_ONLY: Duration = Duration::from_secs(60);
const SHORT_RETRY: Duration = Duration::from_millis(20);

#[tokio::test]
async fn startup_watch_failure_is_visible_but_does_not_prevent_indexing() {
    let (_dir, app, cfg) = fixture();
    let platform = Arc::new(Platform::default());
    platform.start(&app, &cfg, MANUAL_ONLY);
    assert!(meta_json(&app).await["scan"]["completed_at"].is_null());
    app.start_scan(None);
    app.index().await.unwrap();
    let meta = meta_json(&app).await;
    assert_eq!(meta["watch"]["state"], "paused");
    assert_eq!(meta["watch"]["error"], "找不到要監看的路徑。");
    for timestamp in [&meta["watch"]["since"], &meta["scan"]["completed_at"]] {
        let date = chrono::DateTime::parse_from_rfc3339(timestamp.as_str().unwrap()).unwrap();
        assert_eq!(date.offset().local_minus_utc(), 0);
    }
}

#[tokio::test]
async fn background_reattach_stays_recovering_until_outage_edits_are_published() {
    let (dir, app, cfg) = fixture();
    let platform = Arc::new(Platform::default());
    platform.start(&app, &cfg, SHORT_RETRY);
    app.start_scan(None);
    app.index().await.unwrap();
    let before = meta_json(&app).await;
    let gate = app.0.taxonomy_gate.write().await;
    std::fs::write(dir.path().join("during-outage.md"), "# During the outage").unwrap();
    platform.available.store(true, Ordering::Relaxed);
    phase_when(&app, |p| p.watch.state == WatchState::Recovering && p.status.state == JobState::Running).await;
    let checking = meta_json(&app).await;
    assert_eq!(checking["watch"]["since"], before["watch"]["since"]);
    assert_eq!(checking["scan"]["completed_at"], before["scan"]["completed_at"]);
    assert!(app.current_index().repo.file("during-outage.md").is_none());
    drop(gate);
    let published = phase_when(&app, |p| p.watch.state == WatchState::Active).await;
    assert_eq!(published.status.version, 2);
    assert!(published.index.unwrap().repo.file("during-outage.md").is_some());
    let after = meta_json(&app).await;
    assert_eq!(after["watch"], json!({"state":"active","since":null,"error":null}));
    assert_ne!(after["scan"]["completed_at"], before["scan"]["completed_at"]);
}

#[tokio::test]
async fn native_callback_error_scans_even_if_reattachment_fails() {
    let (dir, app, cfg) = fixture();
    let platform = Arc::new(Platform::default());
    platform.available.store(true, Ordering::Relaxed);
    platform.start(&app, &cfg, SHORT_RETRY);
    app.start_scan(None);
    app.index().await.unwrap();
    let gate = app.0.taxonomy_gate.write().await;
    let initial = platform.attached.lock().unwrap().upgrade().unwrap();
    platform.available.store(false, Ordering::Relaxed);
    std::fs::write(dir.path().join("lost.md"), "# Missed notification").unwrap();
    std::thread::spawn(move || initial.0.receive(Err(notify::Error::watch_not_found()))).join().unwrap();
    let interrupted = app.phase();
    assert_eq!(interrupted.watch.state, WatchState::Recovering);
    assert_eq!(interrupted.status.state, JobState::Running);
    drop(gate);
    let paused = phase_when(&app, |p| p.watch.state == WatchState::Paused && p.status.version == 2).await;
    assert!(paused.index.unwrap().repo.file("lost.md").is_some());
    let paused = json!(paused.watch);
    assert_eq!(paused["since"], json!(interrupted.watch)["since"]);
    assert_ne!(paused["error"], json!(interrupted.watch)["error"]);
    std::fs::write(dir.path().join("offline.md"), "# Offline").unwrap();
    platform.available.store(true, Ordering::Relaxed);
    let restored = phase_when(&app, |p| p.watch.state == WatchState::Active).await;
    assert!(restored.index.unwrap().repo.file("offline.md").is_some());
}

#[tokio::test]
async fn manual_rescan_interrupts_backoff_and_verifies_again_after_attachment() {
    let (dir, app, cfg) = fixture();
    let platform = Arc::new(Platform::default());
    platform.start(&app, &cfg, MANUAL_ONLY);
    app.start_scan(None);
    app.index().await.unwrap();
    let gate = app.0.taxonomy_gate.write().await;
    platform.available.store(true, Ordering::Relaxed);
    let response = crate::routes::meta::rescan(State(app.clone())).await;
    assert_eq!(response.status(), StatusCode::OK);
    phase_when(&app, |p| p.watch.state == WatchState::Recovering && p.pending).await;
    std::fs::write(dir.path().join("before-followup.md"), "# New").unwrap();
    drop(gate);
    let restored = phase_when(&app, |p| p.watch.state == WatchState::Active).await;
    assert_eq!(restored.status.version, 3, "both the manual walk and the post-attach walk finished");
    assert!(restored.index.unwrap().repo.file("before-followup.md").is_some());
}

#[tokio::test]
async fn error_during_attachment_invalidates_that_reconciliation_epoch() {
    let (_dir, app, cfg) = fixture();
    let attempts = Arc::new(AtomicUsize::new(0));
    let count = attempts.clone();
    app.watch_files_with(&cfg.config.scan, [MANUAL_ONLY, SHORT_RETRY, MANUAL_ONLY, MANUAL_ONLY], move |events| {
        if count.fetch_add(1, Ordering::Relaxed) == 1 {
            events.receive(Err(notify::Error::watch_not_found()));
            Ok(())
        } else {
            Err(notify::Error::path_not_found())
        }
    });
    app.start_scan(None);
    app.index().await.unwrap();
    app.manual_rescan();
    let result = phase_when(&app, |p| attempts.load(Ordering::Relaxed) >= 3
        && p.watch.state == WatchState::Paused && p.status.state == JobState::Ready).await;
    assert!(result.status.version > 1, "a successful walk cannot clear a newer watcher error");
}

#[tokio::test]
async fn failed_reconciliation_cannot_activate_a_reattached_watcher() {
    let (dir, app, cfg) = fixture();
    let platform = Arc::new(Platform::default());
    platform.start(&app, &cfg, MANUAL_ONLY);
    app.start_scan(None);
    app.index().await.unwrap();
    let original = app.phase();
    std::fs::write(dir.path().join("repograph.toml"), "[[").unwrap();
    platform.available.store(true, Ordering::Relaxed);
    app.manual_rescan();
    let failed = phase_when(&app, |p| p.status.state == JobState::Error
        && json!(p.watch)["error"] == "已重新連接檔案監看，但專案掃描未成功。").await;
    assert_eq!(failed.watch.state, WatchState::Recovering);
    assert_eq!(failed.status.completed_at, original.status.completed_at);
    std::fs::remove_file(dir.path().join("repograph.toml")).unwrap();
    app.manual_rescan();
    phase_when(&app, |p| p.watch.state == WatchState::Active).await;
}

#[tokio::test]
async fn dropping_app_stops_idle_and_backing_off_watchers() {
    for available in [true, false] {
        let (_dir, app, cfg) = fixture();
        let platform = Arc::new(Platform::default());
        platform.available.store(available, Ordering::Relaxed);
        let worker = platform.start(&app, &cfg, MANUAL_ONLY);
        let guard = platform.attached.lock().unwrap().clone();
        assert_eq!(guard.upgrade().is_some(), available);
        let owner = Arc::downgrade(&app.0);
        drop(app);
        tokio::time::timeout(Duration::from_secs(1), worker).await.unwrap().unwrap();
        assert!(owner.upgrade().is_none() && guard.upgrade().is_none());
        assert_eq!(Arc::strong_count(&platform), 1, "the retry factory was released");
    }
}

#[tokio::test]
async fn successful_reconciliation_remains_active_even_if_followup_scan_fails() {
    let (dir, app, cfg) = fixture();
    let platform = Arc::new(Platform::default());
    platform.start(&app, &cfg, MANUAL_ONLY);
    app.start_scan(None);
    app.index().await.unwrap();
    let gate = app.0.taxonomy_gate.write().await;
    platform.available.store(true, Ordering::Relaxed);
    app.manual_rescan();
    phase_when(&app, |p| p.watch.state == WatchState::Recovering && p.pending).await;
    drop(gate);
    let restored = phase_when(&app, |p| p.watch.state == WatchState::Active).await;
    assert!(restored.last_succeeded >= 2);
    std::fs::write(dir.path().join("repograph.toml"), "[[").unwrap();
    app.start_scan(None);
    let broken = phase_when(&app, |p| p.status.state == JobState::Error).await;
    assert_eq!(broken.watch.state, WatchState::Active);
    assert_eq!(broken.status.completed_at, restored.status.completed_at);
}

#[tokio::test(flavor = "multi_thread")]
async fn retired_project_releases_every_background_owner() {
    for read_only in [true, false] {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join("cover.png"), [0u8; 8]).unwrap();
        std::fs::write(d.path().join("notes.md"), "# notes").unwrap();
        let cfg = Settings::inferred(d.path()).unwrap();
        let app = App::new(d.path().to_owned(), None, None, 7878, read_only, &cfg, None).unwrap();
        let weak = Arc::downgrade(&app.0);
        app.start_scan(Some(cfg));
        app.index().await.unwrap();
        app.retire().await;
        assert_eq!(app.start_scan(None), app.phase().completed);
        drop(app);
        let mut released = false;
        for _ in 0..200 {
            if weak.upgrade().is_none() {
                released = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        assert!(released, "retired project (read_only={read_only}) is still referenced");
    }
}
