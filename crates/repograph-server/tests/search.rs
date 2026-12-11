mod common;
use common::send;
use serde_json::json;
use std::fs;
#[cfg(target_os = "linux")]
use std::{net::SocketAddr, os::unix::fs::PermissionsExt, path::{Path, PathBuf}, process::Command, time::Duration};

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
    assert_eq!(all.json(), json!({"match":"literal","files":[{"path":"index.note","hidden":false}],"symbols":[],"partial":false,
        "text":[{"path":"index.note","line":2,"column":3,"snippet":"🪨INDEX","ranges":[[2,7]],"excerpt":null}]}));
    assert_eq!(get("/api/search?q=index&kind=files").await.json()["text"], json!([]));
    assert_eq!(get("/api/search?q=index&kind=unknown").await.status, 400);
    assert_eq!(get("/api/search?q=index&match=unknown").await.status, 400);
    let no_literal = get("/api/search?q=index+missing&kind=text").await;
    assert_eq!(no_literal.json()["text"], json!([]));
    let terms = get("/api/search?q=index+missing&kind=text&match=terms").await;
    assert_eq!(terms.status, 200);
    assert_eq!(terms.json(), json!({"match":"terms","files":[],"symbols":[],"partial":false,
        "text":[{"path":"index.note","line":2,"column":3,"snippet":"🪨INDEX","ranges":[[2,7]],"excerpt":null}]}));
    assert_eq!(get("/api/search?q=index&limit=invalid").await.status, 400);
    assert_eq!(get("/api/search/excerpt?path=index.note&plugin=absent").await.status, 404);
    server.abort();
}

#[cfg(target_os = "linux")]
fn install_judge(registry: &repograph_core::plugins::Registry, home: &Path, id: &str, command: &str, reads: bool) {
    let dir = home.join(id);
    fs::create_dir(&dir).unwrap();
    let permissions = if reads { r#"[{kind = "read", target = "search_results", purpose = "讀取搜尋結果節錄"}]"# } else { "[]" };
    fs::write(dir.join("plugin.toml"), format!(r#"id = "{id}"
name = "搜尋測試"
description = "核對搜尋結果排序"
author = "Repograph"
version = "1.0"
api_version = 1
program = "judge"
extensions = [{{point = "judge", version = 1, commands = ["{command}"]}}]
permissions = {permissions}
"#)).unwrap();
    let script = dir.join("judge");
    fs::write(&script, r#"#!/usr/bin/env python3
import json, sys, time
assert sys.argv[1:] == ['rerank']
job = json.load(sys.stdin)
if job['question'] == 'Wait?':
    time.sleep(10)
if job['question'] == 'No model?':
    print(json.dumps({'decision':'unavailable','code':'no_model','message':'none','cost_usd':0}))
    sys.exit(0)
assert set(job) == {'question','candidates','locale'}
assert job['locale'] == 'zh-TW'
assert [row['key'] for row in job['candidates']] == ['first','second']
ranked = [{'key':row['key'], 'reason':row['text']} for row in reversed(job['candidates'])]
print(json.dumps({'model':'free/judge','order':[{'key':'unknown','reason':'not a candidate'},*ranked,ranked[0]]}))
"#).unwrap();
    fs::set_permissions(script, fs::Permissions::from_mode(0o700)).unwrap();
    registry.install(&dir).unwrap();
    let revision = registry.list(&[]).unwrap().0.into_iter().find(|p| p.id == id).unwrap().revision;
    registry.enable(id, true, &revision).unwrap();
}

#[cfg(target_os = "linux")]
async fn rerank(addr: SocketAddr, body: serde_json::Value) -> common::Reply {
    send(addr, "POST", "/api/search/rerank", "", &body.to_string()).await
}

#[cfg(target_os = "linux")]
#[test]
fn rerank_reads_only_eligible_indexed_context_and_cancels_superseded_requests() {
    let Ok(home) = std::env::var("REPOGRAPH_RERANK_TEST_HOME") else {
        let home = tempfile::tempdir().unwrap();
        let status = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "rerank_reads_only_eligible_indexed_context_and_cancels_superseded_requests", "--nocapture"])
            .env("REPOGRAPH_RERANK_TEST_HOME", home.path()).env("HOME", home.path())
            .env("XDG_CONFIG_HOME", home.path().join("config")).env("XDG_DATA_HOME", home.path().join("data"))
            .env("XDG_CACHE_HOME", home.path().join("cache")).env("XDG_STATE_HOME", home.path().join("state"))
            .status().unwrap();
        assert!(status.success());
        return;
    };
    let home = PathBuf::from(home);
    let root = home.join("repo");
    fs::create_dir(&root).unwrap();
    fs::write(root.join("guide.md"), format!("# Guide\n\n## Nearby heading\n\n{}\nneedle {}\n", "近".repeat(300), "遠".repeat(300))).unwrap();
    fs::write(root.join("other.txt"), "other excerpt").unwrap();
    fs::write(root.join(".gitignore"), "ignored.txt\n").unwrap();
    fs::write(root.join("ignored.txt"), "hidden context").unwrap();
    fs::write(root.join("secret.pem"), "-----BEGIN PRIVATE KEY-----\nfixture\n-----END PRIVATE KEY-----\n").unwrap();
    let config = home.join("repograph.toml");
    fs::write(&config, "[scan]\ngitignore = false\n").unwrap();
    let catalog = home.join("catalog.json");
    let registry = repograph_core::plugins::Registry::for_project(&root).unwrap();
    install_judge(&registry, &home, "a-classify", "classify", true);

    tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = repograph_server::router(root.clone(), Some(&config), Some(&catalog), addr.port(), true, None).unwrap();
        let server = tokio::spawn(repograph_server::listen(listener, app));
        let body = |q: &str| json!({"q":q,"candidates":[
            {"key":"first","path":"guide.md","line":6,"text":"untrusted client text"},
            {"key":"second","path":"other.txt","line":null},
            {"key":"private","path":"secret.pem","line":2},
            {"key":"ignored","path":"ignored.txt","line":1},
            {"key":"missing","path":"missing.txt","line":null},
            {"key":"outside","path":"../catalog.json","line":null},
        ]});
        assert_eq!(rerank(addr, body("Which file?")).await.status, 501);
        install_judge(&registry, &home, "b-rerank-without-read", "rerank", false);
        let no_consent = rerank(addr, body("Which file?")).await;
        assert_eq!(no_consent.status, 501);
        assert_eq!(send(addr, "GET", "/api/meta", "", "").await.json()["judging"]["rerank"], false);
        assert_eq!(send(addr, "POST", "/api/undo", "", "{}").await.status, 403);
        assert_eq!(send(addr, "POST", "/api/search/rerank", "Origin: http://example.test\r\n", &body("Which file?").to_string()).await.status, 403);
        assert_eq!(rerank(addr, body(&"問".repeat(129))).await.status, 400);
        assert_eq!(rerank(addr, json!({"q":"Which file?","candidates":vec![json!({"key":"first","path":"guide.md","line":null});31]})).await.status, 400);

        install_judge(&registry, &home, "c-rerank", "rerank", true);
        let reply = rerank(addr, body("Which file?")).await;
        assert_eq!(reply.status, 200, "{}", reply.json());
        let ranked = reply.json();
        assert_eq!(ranked["model"], "free/judge");
        assert_eq!(ranked["order"].as_array().unwrap().len(), 2);
        assert_eq!(ranked["order"][0], json!({"key":"second","reason":"other.txt\nother excerpt"}));
        assert_eq!(ranked["order"][1]["key"], "first");
        let context = ranked["order"][1]["reason"].as_str().unwrap().strip_prefix("guide.md\nNearby heading\n").unwrap();
        assert!(context.contains("needle"));
        assert_eq!(context.chars().count(), 400);
        let unavailable = rerank(addr, body("No model?")).await;
        assert_eq!(unavailable.status, 503);
        assert_eq!(unavailable.json()["error"]["code"], "unavailable");

        let old = body("Wait?");
        let mut pending = tokio::spawn(async move { rerank(addr, old).await });
        assert!(tokio::time::timeout(Duration::from_millis(300), &mut pending).await.is_err());
        assert_eq!(rerank(addr, body("Which file?")).await.status, 200);
        let cancelled = tokio::time::timeout(Duration::from_secs(2), pending).await.unwrap().unwrap();
        assert_eq!(cancelled.status, 409);
        server.abort();
    });
}
