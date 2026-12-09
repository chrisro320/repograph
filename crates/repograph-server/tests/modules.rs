mod common;
use serde_json::{Value, json};
use std::{fs, net::SocketAddr};
async fn call(addr: SocketAddr, method: &str, url: &str, data: Value, status: u16) -> Value {
    let r = common::send(addr, method, url, "", &data.to_string()).await;
    assert_eq!(r.status, status, "{url}: {}", String::from_utf8_lossy(&r.body));
    r.json()
}
#[tokio::test]
async fn config_group_moves_and_pack_rule_overrides_are_atomic_and_undoable() {
    let repo = tempfile::tempdir().unwrap();
    let data = tempfile::tempdir().unwrap();
    let root = repo.path();
    let config = root.join("repograph.toml");
    fs::create_dir(root.join("packs")).unwrap();
    fs::write(
        root.join("packs/base.toml"),
        "[pack]
name='base'
label='base'
description=''
[[modules.rules]]
id='base-rule'
label='base rule'
from=['a']
to=['b']
",
    )
    .unwrap();
    let original = "use=['base']
[project]
name='Example'
";
    fs::write(&config, original).unwrap();
    for p in ["a", "b"] {
        fs::create_dir(root.join(p)).unwrap();
        fs::write(root.join(p).join("file.md"), "").unwrap();
    }
    fs::write(root.join("a/file.md"), "[b](../b/file.md)").unwrap();
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    let router = repograph_server::router(
        root.into(),
        None,
        Some(&data.path().join("catalog.json")),
        addr.port(),
        false,
        None,
    )
    .unwrap();
    let server = tokio::spawn(repograph_server::listen(l, router));
    let get = || call(addr, "GET", "/api/modules", Value::Null, 200);
    let undo = || call(addr, "POST", "/api/undo", Value::Null, 200);
    let groups = "/api/modules/groups";
    let rules = "/api/modules/rules";
    assert_eq!(get().await["rules"][0]["source"], "pack:base");
    let scan = || call(addr, "GET", "/api/meta", Value::Null, 200);
    let initial_scan = scan().await["scan"].clone();
    let a = call(addr, "POST", groups, json!({"label":"A","paths":["a"]}), 200).await["item"]["id"].clone();
    let b = call(addr, "POST", groups, json!({"label":"B","paths":["b"]}), 200).await["item"]["id"].clone();
    let before = fs::read(&config).unwrap();
    call(addr, "POST", groups, json!({"id":a,"label":"Pair","paths":["a","b"]}), 200).await;
    let graph = get().await;
    let gs: Vec<_> = graph["nodes"].as_array().unwrap().iter().filter(|n| n["kind"] == "group").collect();
    assert_eq!(gs.len(), 1);
    assert_eq!((&gs[0]["label"], &gs[0]["files"]), (&json!("Pair"), &json!(2)));
    undo().await;
    assert_eq!(fs::read(&config).unwrap(), before);
    let graph = get().await;
    assert_eq!(graph["nodes"].as_array().unwrap().iter().filter(|n| n["kind"] == "group").count(), 2);
    call(addr, "DELETE", &format!("{groups}?id={}", b.as_str().unwrap()), Value::Null, 200).await;
    undo().await;
    assert_eq!(fs::read(&config).unwrap(), before);
    call(addr, "DELETE", &format!("{rules}?id=base-rule"), Value::Null, 200).await;
    let rule = &get().await["rules"][0];
    assert_eq!((&rule["enabled"], &rule["source"]), (&json!(false), &json!("project")));
    undo().await;
    assert_eq!(get().await["rules"][0]["source"], "pack:base");
    let r = call(addr, "POST", rules, json!({"from":["b"],"to":["a"]}), 200).await["item"].clone();
    assert_eq!(r["source"], "project");
    let id = r["id"].as_str().unwrap();
    assert!(id.starts_with("r-") && id.len() == 10);
    call(addr, "DELETE", &format!("{rules}?id={id}"), Value::Null, 200).await;
    undo().await;
    assert_eq!(get().await["rules"][0], r);
    assert_eq!(scan().await["scan"], initial_scan);
    tokio::time::sleep(std::time::Duration::from_millis(1250)).await;
    assert_eq!(scan().await["scan"], initial_scan);
    fs::write(&config, original).unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        while scan().await["scan"]["version"] == initial_scan["version"] {
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
    }).await.unwrap();
    assert_eq!(get().await["rules"].as_array().unwrap().len(), 1);
    call(addr, "POST", groups, json!({"label":"Gone","paths":["outside"]}), 400).await;
    call(addr, "GET", "/api/modules?scope=missing", Value::Null, 404).await;
    let impact = call(addr, "GET", "/api/impact?path=b/file.md", Value::Null, 200).await;
    assert_eq!(impact["direct"]["groups"][0]["items"][0]["path"], "a/file.md");
    call(addr, "GET", "/api/impact?path=missing", Value::Null, 404).await;
    server.abort();
}
