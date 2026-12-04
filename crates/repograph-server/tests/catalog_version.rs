mod common;

use common::send;
use std::{fs, process::Command};

#[tokio::test]
async fn external_replacement_and_http_write_publish_distinct_catalog_versions_without_a_scan() {
    let root = tempfile::tempdir().unwrap();
    let external = tempfile::tempdir().unwrap();
    let catalog = external.path().join("new/catalog.json");
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let router = repograph_server::router(root.path().into(), None, Some(&catalog), addr.port(), false, None).unwrap();
    let server = tokio::spawn(repograph_server::listen(listener, router));
    let get = |path| async move { send(addr, "GET", path, "", "").await.json() };
    assert_eq!(get("/api/catalog/planned").await["revision"], "empty");
    let initial = get("/api/meta").await;
    assert_eq!(initial["catalog_version"], 0);
    assert_eq!(initial["catalog_revision"], "empty");
    assert!(!catalog.parent().unwrap().exists());

    fs::create_dir(catalog.parent().unwrap()).unwrap();
    let temp = catalog.with_extension("tmp");
    let replace_externally = || {
        fs::write(&temp, r#"{"version":3,"planned":[],"assets":{},"docs":{},"sets":{}}"#).unwrap();
        assert!(Command::new("mv").arg(&temp).arg(&catalog).status().unwrap().success());
    };
    replace_externally();
    let external = get("/api/meta").await;
    assert_eq!(external["catalog_version"], 1);
    assert_eq!(external["catalog_revision"], get("/api/catalog/planned").await["revision"]);
    assert_eq!(external["scan"]["version"], initial["scan"]["version"]);

    let added = send(addr, "POST", "/api/catalog/planned", "", r#"{"title":"New","target_path":"new.png"}"#).await;
    assert_eq!(added.status, 201, "{}", added.json());
    for _ in 0..2 {
        let meta = get("/api/meta").await;
        assert_eq!(meta["catalog_version"], 2);
        assert_eq!(meta["catalog_revision"], added.json()["revision"]);
        assert_eq!(meta["scan"]["version"], initial["scan"]["version"]);
    }
    // Replace the live inode, not just a missing catalog. Reinstalling identical bytes is not another edit.
    for _ in 0..2 {
        replace_externally();
        let meta = get("/api/meta").await;
        assert_eq!(meta["catalog_version"], 3);
        assert_eq!(meta["catalog_revision"], external["catalog_revision"]);
        assert_eq!(meta["scan"]["version"], initial["scan"]["version"]);
    }
    server.abort();
}
