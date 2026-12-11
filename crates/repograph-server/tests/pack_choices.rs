mod common;
use common::send;
use repograph_core::config::Settings;
use serde_json::Value;
use std::{fs, path::PathBuf, process::Command};

const CASE: &str = "people_switch_packs_per_project_and_every_load_follows";

fn pack(list: &Value, name: &str) -> Value {
    list.as_array().unwrap().iter().find(|p| p["name"] == name).unwrap().clone()
}
fn names(list: &Value) -> Vec<&str> {
    list.as_array().unwrap().iter().map(|p| p["name"].as_str().unwrap()).collect()
}
fn has_res(meta: &Value) -> bool {
    meta["reference_patterns"].as_array().unwrap().iter().any(|p| p["id"] == "res")
}

#[test]
fn people_switch_packs_per_project_and_every_load_follows() {
    if std::env::var("REPOGRAPH_PACK_CASE").ok().as_deref() != Some(CASE) {
        let temp = tempfile::tempdir().unwrap();
        assert!(Command::new(std::env::current_exe().unwrap())
            .args(["--exact", CASE, "--nocapture"])
            .env("REPOGRAPH_PACK_CASE", CASE)
            .env("HOME", temp.path())
            .env("APPDATA", temp.path().join("data"))
            .env("LOCALAPPDATA", temp.path().join("cache"))
            .env("XDG_DATA_HOME", temp.path().join("data"))
            .env("XDG_CACHE_HOME", temp.path().join("cache"))
            .status()
            .unwrap()
            .success());
        return;
    }
    let home = PathBuf::from(std::env::var_os("HOME").unwrap());
    let data = repograph_core::platform::data_dir().unwrap();
    assert!(data.starts_with(&home));
    let root = home.join("repo");
    fs::create_dir(&root).unwrap();
    fs::write(root.join("repograph.toml"), "use=['godot']\n").unwrap();
    fs::write(root.join("project.godot"), "").unwrap();
    tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = repograph_server::router(root.clone(), None, None, addr.port(), false, None).unwrap();
        let server = tokio::spawn(repograph_server::listen(listener, app));

        let listed = send(addr, "GET", "/api/plugins", "", "").await.json();
        let godot = pack(&listed["packs"], "godot");
        assert_eq!([&godot["enabled"], &godot["project_default"], &godot["suggested"]], [true, true, true]);
        assert_eq!(godot["evidence"], serde_json::json!([{"rule":null,"condition":"marker","marker":"project.godot","path":"project.godot"}]));
        assert!(godot["choice"].is_null());
        assert_eq!(pack(&listed["packs"], "unity")["enabled"], false);

        let off = send(addr, "PUT", "/api/packs/godot", "", r#"{"choice":false}"#).await;
        assert_eq!(off.status, 200);
        let godot = pack(&off.json(), "godot");
        assert_eq!([&godot["enabled"], &godot["choice"]], [false, false]);
        let meta = send(addr, "GET", "/api/meta", "", "").await.json();
        assert!(names(&meta["packs"]).is_empty());
        assert!(!has_res(&meta));
        assert!(Settings::load(&root, None).unwrap().packs.is_empty());
        assert!(data.join("pack-choices.json").is_file());

        let on = send(addr, "PUT", "/api/packs/unity", "", r#"{"choice":true}"#).await.json();
        assert_eq!([&pack(&on, "unity")["enabled"], &pack(&on, "unity")["choice"]], [true, true]);
        let back = send(addr, "PUT", "/api/packs/godot", "", r#"{"choice":true}"#).await.json();
        assert_eq!(pack(&back, "godot")["enabled"], true);
        assert!(pack(&back, "godot")["choice"].is_null());
        let meta = send(addr, "GET", "/api/meta", "", "").await.json();
        assert_eq!(names(&meta["packs"]), ["godot", "unity"]);
        assert!(has_res(&meta));

        assert_eq!(send(addr, "PUT", "/api/packs/missing-pack", "", r#"{"choice":true}"#).await.status, 404);
        assert_eq!(send(addr, "PUT", "/api/packs/unity", "", r#"{"choice":"on"}"#).await.status, 400);
        server.abort();
    });
}
