mod common;

use common::send;
use serde_json::{Value, json};
use std::{net::SocketAddr, path::Path, time::Duration};

async fn serve(root: &Path, catalog: &Path, read_only: bool) -> (SocketAddr, tokio::task::JoinHandle<()>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let router = repograph_server::router(root.into(), None, Some(catalog), addr.port(), read_only, None).unwrap();
    (addr, tokio::spawn(async move { repograph_server::listen(listener, router).await.unwrap() }))
}

async fn scan(addr: SocketAddr) -> Value {
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let reply = send(addr, "GET", "/api/sets/candidates", "", "").await;
            assert_eq!(reply.status, 200);
            let result = reply.json();
            if result["ready"] == true {
                break result;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }).await.unwrap()
}

fn matching<'a>(scan: &'a Value, expected: &[&str]) -> &'a Value {
    scan["items"].as_array().unwrap().iter().find(|group| {
        group["members"].as_array().unwrap().iter().map(|member| member["path"].as_str().unwrap()).eq(expected.iter().copied())
    }).unwrap_or_else(|| panic!("missing {expected:?}: {scan}"))
}

fn setup_images(dir: &Path, paths: &[&str]) {
    let image = image::RgbImage::from_pixel(4, 4, image::Rgb([32, 64, 128]));
    for path in paths {
        image.save(dir.join(path)).unwrap();
    }
}

#[tokio::test]
async fn scans_accepts_undoes_and_remembers_rejected_memberships() {
    let repo = tempfile::tempdir().unwrap();
    let storage = tempfile::tempdir().unwrap();
    let catalog = storage.path().join("catalog.json");
    let hero = ["hero_1.png", "hero_2.png", "hero_3.png"];
    let vista = ["vista_1.png", "vista_2.png"];
    setup_images(repo.path(), &hero);
    setup_images(repo.path(), &vista);
    let (addr, server) = serve(repo.path(), &catalog, false).await;

    let first = scan(addr).await;
    let group = matching(&first, &hero);
    assert!(group["clues"].as_array().is_some_and(|clues| !clues.is_empty()));
    assert!(group["members"].as_array().unwrap().iter().all(|file| file["kind"] == "image"));
    let key = group["key"].as_str().unwrap();
    let create = json!({"title": group["title"], "paths": hero}).to_string();
    let created = send(addr, "POST", "/api/sets?unowned=1", "If-Match: empty\r\n", &create).await;
    assert_eq!(created.status, 201);
    let created = created.json();
    assert_eq!(created["item"]["state"], "confirmed");
    let visible = send(addr, "GET", "/api/assets?sets=collapse&q=hero", "", "").await.json();
    assert_eq!(visible["total"], 1);
    assert_eq!(visible["items"][0]["set"]["id"], created["item"]["id"]);
    let owned = scan(addr).await;
    assert_eq!(owned["items"].as_array().unwrap().len(), 1);
    matching(&owned, &vista);
    assert_eq!(send(addr, "POST", "/api/sets?unowned=1", "", &create).await.status, 409);
    assert_eq!(send(addr, "POST", "/api/undo", "", "{}").await.status, 200);
    assert_eq!(send(addr, "GET", "/api/sets", "", "").await.json()["items"], json!([]));
    let undone = scan(addr).await;
    assert_eq!(matching(&undone, &hero)["key"], key);

    let dismiss = json!({"key": key, "dismissed": true}).to_string();
    let dismissed = send(addr, "POST", "/api/sets/candidates/dismiss", &format!("If-Match: {}\r\n", undone["revision"].as_str().unwrap()), &dismiss).await;
    assert_eq!(dismissed.status, 200);
    assert_eq!(send(addr, "POST", "/api/sets/candidates/dismiss", "", &dismiss).await.json(), dismissed.json());
    assert_eq!(send(addr, "POST", "/api/sets?unowned=1", "", &create).await.status, 409);
    let remaining = scan(addr).await;
    assert_eq!(remaining["items"].as_array().unwrap().len(), 1);
    let group = matching(&remaining, &vista);
    let create = json!({"title": group["title"], "paths": vista}).to_string();
    let set = send(addr, "POST", "/api/sets?unowned=1", "", &create).await.json();
    let restore = json!({"key": key, "dismissed": false}).to_string();
    let restored = send(addr, "POST", "/api/sets/candidates/dismiss", "", &restore).await;
    assert_eq!(restored.status, 200);
    assert_eq!(send(addr, "POST", "/api/sets/candidates/dismiss", "", &restore).await.json(), restored.json());
    let candidates = scan(addr).await;
    assert_eq!(candidates["items"].as_array().unwrap().len(), 1);
    assert_eq!(matching(&candidates, &hero)["key"], key);
    assert_eq!(send(addr, "GET", "/api/sets", "", "").await.json()["items"][0]["id"], set["item"]["id"]);
    assert_eq!(send(addr, "POST", "/api/sets/candidates/dismiss", "", &dismiss).await.status, 200);
    let url = format!("/api/set?id={}", set["item"]["id"].as_str().unwrap());
    assert_eq!(send(addr, "DELETE", &url, "", "{}").await.status, 200);
    server.abort();

    let (addr, server) = serve(repo.path(), &catalog, false).await;
    assert_eq!(scan(addr).await["items"], json!([]));
    server.abort();
}

#[tokio::test]
async fn candidate_writes_respect_read_only_and_medialess_scans_are_empty() {
    let repo = tempfile::tempdir().unwrap();
    let storage = tempfile::tempdir().unwrap();
    let catalog = storage.path().join("catalog.json");
    std::fs::write(repo.path().join("README.md"), "# Notes").unwrap();
    let (addr, server) = serve(repo.path(), &catalog, false).await;
    assert_eq!(scan(addr).await["items"], json!([]));
    server.abort();

    let hero = ["hero_1.png", "hero_2.png"];
    setup_images(repo.path(), &hero);
    let (addr, server) = serve(repo.path(), &catalog, true).await;
    let review = scan(addr).await;
    let group = matching(&review, &hero);
    for (url, body) in [
        ("/api/sets?unowned=1", json!({"title": group["title"], "paths": hero})),
        ("/api/sets/candidates/dismiss", json!({"key": group["key"], "dismissed": true})),
        ("/api/sets/candidates/dismiss", json!({"key": group["key"], "dismissed": false})),
    ] {
        let reply = send(addr, "POST", url, "", &body.to_string()).await;
        assert_eq!(reply.status, 403);
        assert_eq!(reply.json()["error"]["code"], "read_only");
    }
    assert!(!catalog.exists());
    server.abort();
}
