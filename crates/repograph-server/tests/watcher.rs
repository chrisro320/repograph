mod common;
use common::send;
use serde_json::Value;
use std::{fs, net::SocketAddr, time::Duration};
use tokio::time::{sleep, timeout};

async fn get(addr: SocketAddr, path: &str) -> Value {
    let reply = send(addr, "GET", path, "", "").await;
    assert_eq!(reply.status, 200, "{path}");
    reply.json()
}

async fn wait_scan(addr: SocketAddr, version: u64, state: &str) {
    timeout(Duration::from_secs(5), async {
        loop {
            let scan = &get(addr, "/api/meta").await["scan"];
            if scan["version"] == version && scan["state"] == state {
                break;
            }
            sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn watcher_publishes_complete_snapshots_and_coalesces_edits_during_the_walk() {
    rayon::ThreadPoolBuilder::new().num_threads(1).build_global().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for path in ["docs", ".repograph", "vendor", "nested/.git"] {
        fs::create_dir_all(root.join(path)).unwrap();
    }
    fs::write(root.join("repograph.toml"), "[scan]\nexclude = ['vendor']\n").unwrap();
    fs::write(root.join("docs/guide.md"), "# Before").unwrap();
    fs::write(root.join("docs/removed.md"), "# Removed").unwrap();
    fs::write(root.join("docs/ThEmE.md"), "# Theme").unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let router = repograph_server::router(root.into(), None, None, addr.port(), true, None).unwrap();
    let server = tokio::spawn(repograph_server::listen(listener, router));
    wait_scan(addr, 1, "ready").await;
    for path in [".repograph/catalog.tmp", "vendor/cache", "nested/.git/cache"] {
        fs::write(root.join(path), "ignore").unwrap();
    }
    sleep(Duration::from_millis(1200)).await;
    assert_eq!(get(addr, "/api/meta").await["scan"]["version"], 1);

    let (parked, parked_rx) = tokio::sync::oneshot::channel();
    let (resume, resume_rx) = std::sync::mpsc::channel::<()>();
    rayon::spawn(move || {
        let _ = parked.send(());
        let _ = resume_rx.recv();
    });
    parked_rx.await.unwrap();
    fs::write(root.join("docs/guide.md"), "# After!").unwrap();
    fs::rename(root.join("docs/removed.md"), root.join("docs/added.md")).unwrap();
    fs::rename(root.join("docs/ThEmE.md"), root.join("docs/theme.rename")).unwrap();
    fs::rename(root.join("docs/theme.rename"), root.join("docs/theme.md")).unwrap();
    wait_scan(addr, 1, "running").await;
    let doc = timeout(Duration::from_secs(1), get(addr, "/api/doc?path=docs%2Fguide.md")).await.unwrap();
    assert_eq!(doc["title"], "Before");
    let list = get(addr, "/api/docs").await;
    assert!(list["docs"].as_array().unwrap().iter().any(|d| d["path"] == "docs/removed.md"));
    for i in 0..200 {
        fs::write(root.join("docs/burst.md"), format!("# Edit {i}")).unwrap();
    }
    sleep(Duration::from_millis(1200)).await;
    drop(resume);
    wait_scan(addr, 3, "ready").await;
    assert_eq!(get(addr, "/api/doc?path=docs%2Fguide.md").await["title"], "After!");
    assert_eq!(get(addr, "/api/doc?path=docs%2Fburst.md").await["title"], "Edit 199");
    let list = get(addr, "/api/docs").await;
    let docs = list["docs"].as_array().unwrap();
    assert!(docs.iter().any(|d| d["path"] == "docs/added.md"));
    assert!(!docs.iter().any(|d| d["path"] == "docs/removed.md"));
    assert!(docs.iter().any(|d| d["path"] == "docs/theme.md"));
    assert!(!docs.iter().any(|d| d["path"] == "docs/ThEmE.md"));
    server.abort();
}
