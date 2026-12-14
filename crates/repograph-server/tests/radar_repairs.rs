mod common;
use common::send;
use serde_json::{Value, json};
use std::{fs, net::SocketAddr, path::Path, time::Duration};

async fn serve(root: &Path, read_only: bool) -> (SocketAddr, tokio::task::JoinHandle<std::io::Result<()>>) {
    let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = socket.local_addr().unwrap();
    let router = repograph_server::router(root.into(), None, None, addr.port(), read_only, None).unwrap();
    (addr, tokio::spawn(repograph_server::listen(socket, router)))
}

async fn post(addr: SocketAddr, path: &str, input: &Value, status: u16) -> Value {
    let reply = send(addr, "POST", path, "", &input.to_string()).await;
    assert_eq!(reply.status, status, "{path}: {}", String::from_utf8_lossy(&reply.body));
    reply.json()
}

async fn check(addr: SocketAddr, counts: [usize; 3]) -> Value {
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let report = send(addr, "GET", "/api/hygiene", "", "").await.json();
            if report["state"] == "ready" {
                let overview = send(addr, "GET", "/api/overview", "", "").await.json();
                let health = &overview["health"];
                assert_eq!(["broken", "format_mismatches", "duplicates"].map(|k| report[k].as_array().unwrap().len()), counts);
                assert_eq!(["broken_refs", "format_mismatches", "duplicate_groups"].map(|k| health[k].as_u64().unwrap() as usize), counts);
                return report;
            }
            assert_ne!(report["state"], "error", "{report}");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }).await.unwrap()
}

#[tokio::test]
async fn repairs_refresh_both_screens_and_undo_only_their_own_changes() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let original = "[doc](gone.md#point) ![pic](photo.png) [keep](kept.txt)";
    fs::write(root.join("repograph.toml"), "[zones.copies]\npaths=['lab']\nrole='experiment'\n").unwrap();
    fs::create_dir(root.join("lab")).unwrap();
    fs::write(root.join("README.md"), original).unwrap();
    fs::write(root.join("new.md"), "# Point").unwrap();
    fs::write(root.join("photo.png"), b"\xff\xd8\xff\xe0test").unwrap();
    for name in ["kept.txt", "lab/copy.txt"] { fs::write(root.join(name), "same").unwrap(); }
    let (addr, server) = serve(root, false).await;
    let report = check(addr, [1, 1, 1]).await;
    let link = &report["broken"][0];
    let repair = "/api/hygiene/repair";
    let recycle = "/api/hygiene/deduplicate";
    let relink = json!({"kind":"broken", "path":link["from"], "line":link["line"], "col":link["col"], "raw":link["raw"], "new_path":"new.md"});
    let format = json!({"kind":"format", "path":"photo.png", "detected":"jpg"});
    let group = json!({"hash":report["duplicates"][0]["hash"], "keep":"kept.txt", "paths":["lab/copy.txt"]});
    let first = post(addr, repair, &relink, 200).await;
    check(addr, [0, 1, 1]).await;
    post(addr, repair, &relink, 409).await;
    let second = post(addr, repair, &format, 200).await;
    check(addr, [0, 0, 1]).await;
    assert_eq!(fs::read_to_string(root.join("README.md")).unwrap(), original.replace("gone.md", "new.md").replace(".png", ".jpg"));
    let trash = post(addr, recycle, &group, 200).await;
    assert_eq!(trash["skipped"], json!([]), "{trash}");
    check(addr, [0, 0, 0]).await;
    assert!(!root.join("lab/copy.txt").exists());
    assert!(root.join("kept.txt").exists());
    let undo = |change: &Value| format!("/api/tx/{}/undo", change["batch_id"].as_str().unwrap());
    post(addr, &undo(&first), &json!({}), 409).await;
    let restore = json!({"batch_id":trash["batch"]["id"]});
    fs::write(root.join("lab/copy.txt"), "edited").unwrap();
    assert_eq!(post(addr, "/api/trash/restore", &restore, 200).await["skipped"][0]["reason"], "occupied");
    assert_eq!(fs::read_to_string(root.join("lab/copy.txt")).unwrap(), "edited");
    fs::remove_file(root.join("lab/copy.txt")).unwrap();
    post(addr, "/api/trash/restore", &restore, 200).await;
    check(addr, [0, 0, 1]).await;
    post(addr, &undo(&second), &json!({}), 200).await;
    check(addr, [0, 1, 1]).await;
    post(addr, &undo(&first), &json!({}), 200).await;
    check(addr, [1, 1, 1]).await;
    assert_eq!(fs::read_to_string(root.join("README.md")).unwrap(), original);
    server.abort();
    let (addr, server) = serve(root, true).await;
    for request in [relink, format] { post(addr, repair, &request, 403).await; }
    post(addr, recycle, &group, 403).await;
    server.abort();
}

#[tokio::test]
async fn batch_repairs_apply_as_one_change_and_report_skips() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let original = "![a](a.png) ![b](b.png) ![c](c.png)";
    fs::write(root.join("README.md"), original).unwrap();
    for (name, tail) in [("a.png", "a"), ("b.png", "b"), ("c.png", "c")] { fs::write(root.join(name), [b"\xff\xd8\xff\xe0".as_slice(), tail.as_bytes()].concat()).unwrap(); }
    fs::write(root.join("c.jpg"), "occupied").unwrap();
    let (addr, server) = serve(root, false).await;
    check(addr, [0, 3, 0]).await;
    let batch = "/api/hygiene/repair/batch";
    let list: Vec<Value> = ["a.png", "b.png", "c.png"].iter().map(|path| json!({"kind":"format", "path":path, "detected":"jpg"})).collect();
    let items = json!({ "items": list });
    let mixed = json!({"items":[{"kind":"format", "path":"a.png", "detected":"jpg"}, {"kind":"broken", "path":"README.md", "line":1, "col":6, "raw":"a.png", "new_path":"b.png"}]});
    post(addr, batch, &mixed, 400).await;
    let done = post(addr, batch, &items, 200).await;
    assert_eq!(done["repaired"], 2, "{done}");
    assert_eq!(done["skipped"].as_array().unwrap().len(), 1);
    assert_eq!(done["skipped"][0]["path"], "c.png");
    check(addr, [0, 1, 0]).await;
    assert_eq!(fs::read_to_string(root.join("README.md")).unwrap(), "![a](a.jpg) ![b](b.jpg) ![c](c.png)");
    post(addr, &format!("/api/tx/{}/undo", done["batch_id"].as_str().unwrap()), &json!({}), 200).await;
    check(addr, [0, 3, 0]).await;
    assert_eq!(fs::read_to_string(root.join("README.md")).unwrap(), original);
    server.abort();
    let (addr, server) = serve(root, true).await;
    post(addr, batch, &items, 403).await;
    server.abort();
}
