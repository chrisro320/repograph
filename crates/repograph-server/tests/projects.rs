mod common;

use common::send;
use serde_json::{Value, json};
use std::{fs, path::Path};

fn saved(file: &Path) -> Value {
    serde_json::from_slice(&fs::read(file).unwrap()).unwrap()
}

fn ids(state: &Value) -> Vec<&str> {
    state["recent"].as_array().unwrap().iter().map(|e| e["id"].as_str().unwrap()).collect()
}

#[tokio::test]
async fn switching_projects_shares_the_desktop_list_without_losing_the_current_project() {
    let home = tempfile::tempdir().unwrap();
    let first = tempfile::tempdir().unwrap();
    let second = tempfile::tempdir().unwrap();
    let shelf = tempfile::tempdir().unwrap();
    fs::write(first.path().join("a.md"), "# a").unwrap();
    fs::write(second.path().join("b.md"), "# b").unwrap();
    fs::write(first.path().join("a.png"), "a").unwrap();
    fs::write(second.path().join("b.png"), "b").unwrap();
    let fresh = shelf.path().join("Fresh Notes");
    fs::create_dir_all(fresh.join("docs")).unwrap();
    fs::write(fresh.join("docs/readme.md"), "# fresh").unwrap();
    fs::create_dir(shelf.path().join(".hidden")).unwrap();
    let a = first.path().canonicalize().unwrap();
    let b = second.path().canonicalize().unwrap();
    let file = home.path().join("config/repograph/desktop-state.json");
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    let project_prefs = json!({"/elsewhere": {"repograph.project.tree.open": "[]"}});
    fs::write(&file, serde_json::to_vec_pretty(&json!({
        "version": 1,
        "recent": [
            {"id": "a", "name": "A 專案", "root": a, "config": null, "catalog": null, "read_only": false, "last_hash": "#/docs"},
            {"id": "b", "name": "B 專案", "root": b, "read_only": false, "last_hash": "#/tree", "pinned_by_hand": true},
            {"id": "gone", "name": "離線專案", "root": home.path().join("unplugged"), "read_only": false}
        ],
        "prefs": {"repograph.theme": "stone"},
        "views": {"/elsewhere": []},
        "project_prefs": project_prefs,
        "last_project_id": "a"
    })).unwrap()).unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let data = home.path().join("data").join("repograph");
    let places = repograph_server::Places { state: file.clone(), data: data.clone() };
    let router = repograph_server::workspace(a.clone(), None, None, addr.port(), false, None, places).unwrap();
    let server = tokio::spawn(repograph_server::listen(listener, router));
    let get = |path: String| async move { send(addr, "GET", &path, "", "").await.json() };
    let call = |verb: &'static str, path: &'static str, body: String| async move { send(addr, verb, path, "", &body).await };

    let listed = get("/api/projects".into()).await;
    assert_eq!(listed["current_id"], "a");
    assert_eq!(listed["recent"][1]["issue"], Value::Null);
    assert!(listed["recent"][2]["issue"].as_str().unwrap().contains("找不到專案資料夾"));
    let original = get("/api/meta".into()).await;
    assert_eq!(original["switchable"], true);
    let old_session = original["project_session"].as_str().unwrap().to_owned();
    assert_eq!(get("/api/assets".into()).await["items"][0]["path"], "a.png");

    let refused = call("POST", "/api/projects/switch", r#"{"id":"gone"}"#.into()).await;
    assert_eq!(refused.status, 409);
    assert_eq!(refused.json()["error"]["code"], "unavailable");
    assert_eq!(get("/api/meta".into()).await["repo_root"], json!(a));

    let switched = call("POST", "/api/projects/switch", r#"{"id":"b"}"#.into()).await;
    assert_eq!(switched.status, 200, "{}", switched.json());
    assert_eq!(switched.json()["hash"], "#/tree");
    let meta = get("/api/meta".into()).await;
    assert_eq!(meta["repo_root"], json!(b));
    assert_eq!(get("/api/assets".into()).await["items"][0]["path"], "b.png");
    let session = meta["project_session"].as_str().unwrap().to_owned();
    assert_ne!(session, old_session);
    let state = saved(&file);
    assert_eq!(ids(&state), ["b", "a", "gone"]);
    assert_eq!(state["last_project_id"], "b");
    assert_eq!(state["recent"][0]["name"], json!(b.file_name().unwrap().to_str().unwrap()));
    assert_eq!(state["recent"][0]["pinned_by_hand"], true);
    assert_eq!(state["prefs"], json!({"repograph.theme": "stone"}));
    assert_eq!(state["views"], json!({"/elsewhere": []}));
    assert_eq!(state["project_prefs"], project_prefs);
    assert_eq!(get("/api/projects".into()).await["current_id"], "b");

    let stale = send(addr, "POST", "/api/rescan", &format!("X-Repograph-Project: {old_session}\r\n"), "").await;
    assert_eq!(stale.status, 409);
    assert_eq!(stale.json()["error"]["code"], "project_switched");
    let fresh_write = send(addr, "POST", "/api/rescan", &format!("X-Repograph-Project: {session}\r\n"), "").await;
    assert_eq!(fresh_write.status, 200);

    assert_eq!(call("DELETE", "/api/projects/b", String::new()).await.status, 409);
    let removed = call("DELETE", "/api/projects/a", String::new()).await;
    assert_eq!(removed.status, 200);
    assert_eq!(ids(&saved(&file)), ["b", "gone"]);
    let restored = call("POST", "/api/projects/a/restore", String::new()).await;
    assert_eq!(restored.status, 200);
    assert_eq!(ids(&saved(&file)), ["b", "a", "gone"]);
    assert_eq!(call("POST", "/api/projects/a/restore", String::new()).await.status, 404);

    let locked = call("POST", "/api/projects/read-only", r#"{"read_only":true}"#.into()).await;
    assert_eq!(locked.status, 200, "{}", locked.json());
    assert_eq!(get("/api/meta".into()).await["read_only"], true);
    let state = saved(&file);
    assert_eq!(ids(&state), ["b", "a", "gone"]);
    assert_eq!(state["recent"][0]["read_only"], true);
    let blocked = call("POST", "/api/catalog/planned", r#"{"title":"New","target_path":"new.png"}"#.into()).await;
    assert_eq!(blocked.status, 403);

    let listing = get(format!("/api/projects/browse?path={}", shelf.path().display())).await;
    let names: Vec<_> = listing["dirs"].as_array().unwrap().iter().map(|d| d["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["Fresh Notes"]);

    let opened = call("POST", "/api/projects/open", json!({"root": fresh}).to_string()).await;
    assert_eq!(opened.status, 200, "{}", opened.json());
    let meta = get("/api/meta".into()).await;
    let catalog = data.join("fresh-notes").join("catalog.json");
    assert_eq!(meta["repo_root"], json!(fresh.canonicalize().unwrap()));
    assert_eq!(meta["catalog_path"], json!(catalog));
    assert_eq!(meta["read_only"], false);
    assert!(!fresh.join(".repograph").exists());
    let state = saved(&file);
    assert_eq!(state["recent"][0]["catalog"], json!(catalog));
    assert!(state["recent"][0].get("config").is_none());
    assert_eq!(state["recent"].as_array().unwrap().len(), 4);

    let again = call("POST", "/api/projects/open", json!({"root": fresh}).to_string()).await;
    assert_eq!(again.json()["changed"], false);
    assert_eq!(saved(&file)["recent"].as_array().unwrap().len(), 4);
    server.abort();
}
