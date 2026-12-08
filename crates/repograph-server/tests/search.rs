mod common;
use common::send;
use serde_json::json;
use std::fs;

#[tokio::test]
async fn read_only_project_search_returns_tree_destinations_and_rejects_invalid_queries() {
    let root = tempfile::tempdir().unwrap();
    let external = tempfile::tempdir().unwrap();
    fs::write(root.path().join("index.note"), "first\n🪨INDEX").unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let app = repograph_server::router(root.path().into(), None, Some(&external.path().join("catalog.json")), addr.port(), true, None).unwrap();
    let server = tokio::spawn(repograph_server::listen(listener, app));
    let get = |url| send(addr, "GET", url, "", "");
    let all = get("/api/search?q=index").await;
    assert_eq!(all.status, 200);
    assert_eq!(all.json(), json!({"files":[{"path":"index.note","hidden":false}],"symbols":[],"partial":false,
        "text":[{"path":"index.note","line":2,"column":3,"snippet":"🪨INDEX","ranges":[[2,7]],"excerpt":null}]}));
    assert_eq!(get("/api/search?q=index&kind=files").await.json()["text"], json!([]));
    assert_eq!(get("/api/search?q=index&kind=unknown").await.status, 400);
    assert_eq!(get("/api/search?q=index&limit=invalid").await.status, 400);
    assert_eq!(get("/api/search/excerpt?path=index.note&plugin=absent").await.status, 404);
    server.abort();
}
