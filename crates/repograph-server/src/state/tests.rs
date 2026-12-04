use super::*;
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
            std::fs::write(d.path().join("repograph.toml"), "[[").unwrap();
            let mut rx = app.0.scan.subscribe();
            app.start_scan(None);
            assert!(Arc::ptr_eq(&original, &app.index().await.unwrap()));
            rx.wait_for(|p| p.status.state == JobState::Error)
                .await
                .unwrap();
            assert!(Arc::ptr_eq(&original, &app.index().await.unwrap()));
            assert_eq!(app.phase().status.version, 1);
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
