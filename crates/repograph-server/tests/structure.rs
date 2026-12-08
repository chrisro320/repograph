mod common;

use common::send;
use serde_json::json;
use std::fs;

#[tokio::test]
async fn read_only_structure_links_indexed_paths_and_returns_parse_errors() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    fs::write(root.join("good.json"), r#"{"link":"target.txt"}"#).unwrap();
    fs::write(root.join("bad.yml"), "invalid: [").unwrap();
    fs::write(root.join("target.txt"), "contents").unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let app = repograph_server::router(root.into(), None, None, addr.port(), true, None).unwrap();
    let server = tokio::spawn(repograph_server::listen(listener, app));
    let good = send(addr, "GET", "/api/structure?path=good.json", "", "").await;
    assert_eq!(good.status, 200);
    assert_eq!(good.json()["root"]["entries"][0], json!({
        "key": "link", "value": {"kind": "string", "value": "target.txt", "paths": ["target.txt"]},
    }));
    let bad = send(addr, "GET", "/api/structure?path=bad.yml", "", "").await;
    assert_eq!(bad.status, 200);
    let data = bad.json();
    assert!(data["root"].is_null());
    assert!(data["error"].as_str().unwrap().contains("無法解析 YAML"));
    for (path, status) in [("missing.json", 404), ("target.txt", 400), ("..%2Fsecret.json", 400)] {
        assert_eq!(send(addr, "GET", &format!("/api/structure?path={path}"), "", "").await.status, status);
    }
    server.abort();
}
