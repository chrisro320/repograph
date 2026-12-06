use super::{Fixture, Server, enable, fs, isolated, json};
use serde_json::Value;
use std::time::Duration;

const APPLY: &str = "/api/preview/apply";
const UNDO: &str = "/api/preview/undo";
const SWAPS: &str = "/api/preview/swaps?target=demo/target.img";
const TARGET: &str = "demo/target.img";
const SHARED_B: &str = "library/b.IMG";

#[test]
fn preview_apply_frozen_b_then_reopen_and_undo() {
    isolated("writes::preview_apply_frozen_b_then_reopen_and_undo", roundtrip);
}

async fn roundtrip(f: Fixture) {
    f.register("");
    let catalog = f.base.join("audit/catalog.json");
    fs::create_dir_all(catalog.parent().unwrap()).unwrap();
    let server = Server::with_catalog(&f.repo, false, Some(&catalog)).await;
    enable(&server).await;
    let sidecars = ["demo/target.img.import", "demo/target.img.uid", "demo/other.img"];
    fs::write(f.repo.join(sidecars[0]), b"original settings\0").unwrap();
    fs::write(f.repo.join(sidecars[1]), b"original uid\n").unwrap();
    let intact = sidecars.map(|path| fs::read(f.repo.join(path)).unwrap());
    let original = b"target \0\xff contents";
    fs::write(f.repo.join(TARGET), original).unwrap();
    fs::create_dir(f.repo.join("library")).unwrap();
    fs::rename(f.repo.join("demo/b.IMG"), f.repo.join(SHARED_B)).unwrap();
    server.wait_for(server.open(200).await, "ready").await;
    let outside_target = server.call("POST", "/api/preview/trial", json!({ "target": SHARED_B, "candidate": "demo/c.img" }), 400).await;
    assert_eq!(outside_target["error"]["code"], "bad_request");
    server.trial("a.img", "target.img", 200).await;
    assert_eq!(server.call("POST", APPLY, json!({ "trial": 1 }), 409).await["error"]["code"], "conflict");
    let trial_b = server.call("POST", "/api/preview/trial", json!({ "target": TARGET, "candidate": SHARED_B }), 200).await;
    server.wait_for(trial_b, "ready").await;
    server.wait_for(server.trial("c.img", "target.img", 200).await, "ready").await;
    assert_eq!(server.call("POST", APPLY, json!({ "trial": 2 }), 409).await["error"]["code"], "conflict");
    fs::write(f.repo.join(SHARED_B), b"changed source B").unwrap();
    let b = server.call("POST", "/api/preview/select", json!({ "key": "B" }), 200).await;
    let b = server.wait_for(b, "ready").await;
    assert_eq!(b["applicable"], true);
    let (one, two) = tokio::join!(
        server.request("POST", APPLY, json!({ "trial": b["current"]["trial"] })),
        server.request("POST", APPLY, json!({ "trial": b["current"]["trial"] })),
    );
    let mut statuses = [one.status, two.status];
    statuses.sort_unstable();
    assert_eq!(statuses, [200, 409]);
    let applied = if one.status == 200 { one.json() } else { two.json() };
    assert_eq!(applied["refreshed"], true, "{applied}");
    assert!(applied["refresh_error"].is_null());
    assert_eq!(applied["swap"]["state"], "applied");
    assert_eq!(applied["swap"]["candidate"], SHARED_B);
    assert_eq!(applied["swap"]["from_sha"], b["original"]["sha256"]);
    assert_eq!(applied["swap"]["to_sha"], b["candidates"][1]["sha256"]);
    assert_eq!(fs::read(f.repo.join(TARGET)).unwrap(), b"candidate B");
    assert_eq!(fs::read(f.repo.join(SHARED_B)).unwrap(), b"changed source B");
    assert_eq!(sidecars.map(|path| fs::read(f.repo.join(path)).unwrap()), intact);
    let current = server.call("GET", "/api/preview/session", Value::Null, 200).await;
    assert_eq!(current["applicable"], false);
    assert!(current["version"].as_u64().unwrap() > b["version"].as_u64().unwrap());
    let id = applied["swap"]["id"].as_str().unwrap();
    let directory = f.repo.join(".repograph/swaps");
    assert_eq!(fs::read(directory.join(".gitignore")).unwrap(), b"*");
    assert_eq!(fs::read(directory.join(id).join("original")).unwrap(), original);
    assert!(!f.repo.join(".repograph/swap-log.jsonl").exists());
    assert_eq!(server.call("DELETE", "/api/preview/session", Value::Null, 200).await["closed"], true);
    drop(server);

    let read_only = Server::with_catalog(&f.repo, true, Some(&catalog)).await;
    assert_eq!(read_only.call("GET", SWAPS, Value::Null, 200).await["swaps"][0]["undoable"], false);
    assert_eq!(read_only.call("POST", APPLY, json!({ "trial": 0 }), 403).await["error"]["code"], "read_only");
    assert_eq!(read_only.call("POST", UNDO, json!({ "swap_id": id }), 403).await["error"]["code"], "read_only");
    drop(read_only);

    let reopened = Server::with_catalog(&f.repo, false, Some(&catalog)).await;
    let listed = reopened.call("GET", SWAPS, Value::Null, 200).await;
    assert_eq!(listed["swaps"], json!([applied["swap"]]));
    assert_eq!(reopened.call("GET", "/api/preview/swaps?target=demo/other.img", Value::Null, 200).await["swaps"], json!([]));
    let (one, two) = tokio::join!(
        reopened.request("POST", UNDO, json!({ "swap_id": id })),
        reopened.request("POST", UNDO, json!({ "swap_id": id })),
    );
    let mut statuses = [one.status, two.status];
    statuses.sort_unstable();
    assert_eq!(statuses, [200, 409]);
    let undone = if one.status == 200 { one.json() } else { two.json() };
    assert_eq!(undone["refreshed"], true, "{undone}");
    assert_eq!(undone["swap"]["state"], "restored");
    assert_eq!(undone["swap"]["undoable"], false);
    assert_eq!(fs::read(f.repo.join(TARGET)).unwrap(), original);
    assert_eq!(sidecars.map(|path| fs::read(f.repo.join(path)).unwrap()), intact);
    let log = fs::read_to_string(catalog.with_file_name("swap-log.jsonl")).unwrap();
    let lines: Vec<Value> = log.lines().map(|line| serde_json::from_str(line).unwrap()).collect();
    assert_eq!(lines.len(), 2);
    for (entry, action) in lines.iter().zip(["apply", "undo"]) {
        assert_eq!(entry["action"], action);
        assert_eq!(entry["target"], TARGET);
        assert_eq!(entry["swap_id"], id);
        assert_eq!(entry["from_sha"], applied["swap"]["from_sha"]);
        assert_eq!(entry["to_sha"], applied["swap"]["to_sha"]);
        assert!(entry["ts"].is_string());
    }
}

async fn ready(f: &Fixture) -> (Server, Value) {
    let server = f.serve(false).await;
    server.wait_for(server.open(200).await, "ready").await;
    let active = server.wait_for(server.trial("b.IMG", "target.img", 200).await, "ready").await;
    (server, json!({ "trial": active["current"]["trial"] }))
}

#[test]
fn preview_undo_of_current_trial_allows_reapplying_it() {
    isolated("writes::preview_undo_of_current_trial_allows_reapplying_it", reapply);
}

async fn reapply(f: Fixture) {
    let (server, apply) = ready(&f).await;
    let first = server.call("POST", APPLY, apply.clone(), 200).await;
    let applied = server.call("GET", "/api/preview/session", Value::Null, 200).await;
    assert_eq!(applied["applicable"], false);
    server.call("POST", UNDO, json!({ "swap_id": first["swap"]["id"] }), 200).await;
    let restored = server.call("GET", "/api/preview/session", Value::Null, 200).await;
    assert_eq!(restored["current"]["trial"], apply["trial"]);
    assert_eq!(restored["applicable"], true);
    assert!(restored["version"].as_u64().unwrap() > applied["version"].as_u64().unwrap());
    assert_eq!(fs::read(f.repo.join(TARGET)).unwrap(), b"initial");
    let second = server.call("POST", APPLY, apply, 200).await;
    assert_ne!(first["swap"]["id"], second["swap"]["id"]);
    assert_eq!(fs::read(f.repo.join(TARGET)).unwrap(), b"candidate B");
}

#[test]
fn preview_external_changes_are_not_overwritten() {
    isolated("writes::preview_external_changes_are_not_overwritten", conflicts);
}

async fn conflicts(f: Fixture) {
    let (server, apply) = ready(&f).await;
    assert_eq!(server.call("POST", APPLY, json!({ "trial": 0 }), 409).await["error"]["code"], "conflict");
    let target = f.repo.join(TARGET);
    fs::write(&target, b"an external edit before applying").unwrap();
    let error = server.call("POST", APPLY, apply.clone(), 409).await;
    assert_eq!(error["error"], json!({ "code": "conflict", "message": "目標已更新，請以新版重新試換" }));
    assert_eq!(fs::read(&target).unwrap(), b"an external edit before applying");
    assert!(!f.repo.join(".repograph/swaps").exists());
    assert!(!f.repo.join(".repograph/swap-log.jsonl").exists());
    fs::write(&target, b"initial").unwrap();
    let write = server.call("POST", APPLY, apply, 200).await;
    fs::write(&target, b"another external edit after applying").unwrap();
    assert_eq!(server.call("GET", SWAPS, Value::Null, 200).await["swaps"][0]["undoable"], false);
    let error = server.call("POST", UNDO, json!({ "swap_id": write["swap"]["id"] }), 409).await;
    assert_eq!(error["error"], json!({ "code": "conflict", "message": "目標在套用後又被修改，保留現有內容" }));
    assert_eq!(fs::read(&target).unwrap(), b"another external edit after applying");
}

#[test]
fn preview_backup_failure_is_internal_and_preserves_target() {
    isolated("writes::preview_backup_failure_is_internal_and_preserves_target", backup_failure);
}

async fn backup_failure(f: Fixture) {
    let (server, apply) = ready(&f).await;
    let path = f.repo.join(".repograph/swaps");
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, b"directory unavailable").unwrap();
    assert_eq!(server.call("POST", APPLY, apply, 500).await["error"]["code"], "internal");
    assert_eq!(fs::read(f.repo.join(TARGET)).unwrap(), b"initial");
    assert_eq!(fs::read(&path).unwrap(), b"directory unavailable");
    assert!(!path.with_file_name("swap-log.jsonl").exists());
}

#[test]
fn preview_refresh_failure_keeps_committed_swap_undoable() {
    isolated("writes::preview_refresh_failure_keeps_committed_swap_undoable", refresh_failure);
}

async fn refresh_failure(f: Fixture) {
    let config = f.repo.join("repograph.toml");
    fs::write(&config, "[project]\nname = '測試專案'\n").unwrap();
    let (server, apply) = ready(&f).await;
    wait_until_scanned(&server).await;
    fs::write(&config, "[invalid configuration").unwrap();
    let outcome = server.call("POST", APPLY, apply, 200).await;
    assert_eq!(outcome["refreshed"], false);
    assert!(outcome["refresh_error"].as_str().unwrap().contains("無法重新掃描專案"));
    assert_eq!(fs::read(f.repo.join(TARGET)).unwrap(), b"candidate B");
    assert_eq!(server.call("GET", SWAPS, Value::Null, 200).await["swaps"][0]["undoable"], true);
    fs::write(config, "[project]\nname = '測試專案'\n").unwrap();
    let outcome = server.call("POST", UNDO, json!({ "swap_id": outcome["swap"]["id"] }), 200).await;
    assert_eq!(outcome["refreshed"], true);
    assert_eq!(fs::read(f.repo.join(TARGET)).unwrap(), b"initial");
}

async fn wait_until_scanned(server: &Server) {
    tokio::time::timeout(Duration::from_secs(2), async {
        loop {
            let state = server.call("GET", "/api/meta", Value::Null, 200).await;
            if state["scan"]["state"] == "ready" { return }
            assert!(state["scan"]["error"].is_null(), "{state}");
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }).await.unwrap();
}
