mod common;
use common::send;
use serde_json::json;
use std::{fs, net::SocketAddr, path::Path};

async fn serve(root: &Path, read_only: bool) -> (SocketAddr, tokio::task::JoinHandle<std::io::Result<()>>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let router = repograph_server::router(root.into(), None, None, addr.port(), read_only, None).unwrap();
    (addr, tokio::spawn(repograph_server::listen(listener, router)))
}

#[tokio::test]
async fn read_only_allows_only_plan_discard_and_keeps_origin_protection() {
    let root = tempfile::tempdir().unwrap();
    fs::write(root.path().join("keep.txt"), "unchanged").unwrap();
    let (addr, server) = serve(root.path(), true).await;
    let discarded = send(addr, "DELETE", "/api/plans/stage-expired", "", "").await;
    assert_eq!(discarded.status, 200);
    assert_eq!(discarded.json(), json!({"plan_id":"stage-expired"}));
    for (method, path) in [
        ("POST", "/api/plans/stage-expired/apply"),
        ("DELETE", "/api/plans/stage-expired/apply"),
        ("DELETE", "/api/catalog/planned/other"),
        ("POST", "/api/trash/purge"),
    ] {
        let reply = send(addr, method, path, "", "{}").await;
        assert_eq!(reply.status, 403, "{method} {path}");
        assert_eq!(reply.json()["error"]["code"], "read_only");
    }
    let foreign = send(addr, "DELETE", "/api/plans/stage-expired", "Origin: http://untrusted.example\r\n", "").await;
    assert_eq!(foreign.status, 403);
    assert_eq!(foreign.json()["error"]["code"], "bad_request");
    assert_eq!(fs::read_to_string(root.path().join("keep.txt")).unwrap(), "unchanged");
    server.abort();
}

#[tokio::test]
async fn basket_accepts_all_unprotected_copies_without_removing_files() {
    let root = tempfile::tempdir().unwrap();
    fs::write(root.path().join("repograph.toml"), "[zones.lab]\npaths=['lab']\nrole='experiment'\n").unwrap();
    fs::create_dir(root.path().join("lab")).unwrap();
    for name in ["a.png", "b.png"] { fs::write(root.path().join("lab").join(name), b"same content").unwrap(); }
    let (addr, server) = serve(root.path(), false).await;
    let paths = ["lab/a.png", "lab/b.png"];
    let reply = send(addr, "PATCH", "/api/catalog/assets", "", &json!({"paths":paths,"patch":{"cleanup":"to_clean"}}).to_string()).await;
    assert_eq!(reply.status, 200);
    let result = reply.json();
    assert_eq!(result["item"]["updated"], json!(paths));
    assert_eq!(result["item"]["rejected"], json!([]));
    for path in paths { assert_eq!(fs::read(root.path().join(path)).unwrap(), b"same content"); }
    server.abort();
}
