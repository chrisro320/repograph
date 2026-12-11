mod common;
use common::send;
use serde_json::{Value, json};
use std::{fs, net::SocketAddr, path::Path, time::Duration};
#[cfg(target_os = "linux")]
use std::{io::Write, os::unix::fs::OpenOptionsExt, process::Command};

async fn serve(root: &Path, read_only: bool) -> (SocketAddr, tokio::task::JoinHandle<()>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let app = repograph_server::router(root.into(), None, None, addr.port(), read_only, None).unwrap();
    (addr, tokio::spawn(async move { repograph_server::listen(listener, app).await.unwrap(); }))
}
async fn get(addr: SocketAddr, path: &str) -> Value {
    let r = send(addr, "GET", path, "", "").await;
    assert_eq!(r.status, 200);
    r.json()
}
async fn complete(addr: SocketAddr) -> Value {
    tokio::time::timeout(Duration::from_secs(15), async {
        loop {
            let result = get(addr, "/api/packs/suggestions").await;
            if result["pending"] == false { break result["packs"].clone(); }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }).await.unwrap()
}
#[cfg(target_os = "linux")]
async fn dismiss(addr: SocketAddr, dismissed: bool) {
    let input = json!({"dismissed": dismissed});
    let r = send(addr, "PUT", "/api/packs/web-public/suggestion", "", &input.to_string()).await;
    assert_eq!(r.status, 200);
    assert_eq!(r.json(), input);
}
#[cfg(target_os = "linux")]
#[test]
fn suggestions_compare_real_results_and_remember_dismissals() {
    let case = "suggestions_compare_real_results_and_remember_dismissals";
    if std::env::var_os("REPOGRAPH_IMPACT_CASE").is_none() {
        let temp = tempfile::tempdir().unwrap();
        assert!(Command::new(std::env::current_exe().unwrap()).args(["--exact", case, "--nocapture"])
            .env("REPOGRAPH_IMPACT_CASE", case).env("HOME", temp.path()).env("XDG_DATA_HOME", temp.path().join("data"))
            .env("XDG_CACHE_HOME", temp.path().join("cache")).env("XDG_CONFIG_HOME", temp.path().join("config")).status().unwrap().success());
        return;
    }
    let home = std::env::home_dir().unwrap();
    let root = home.join("repo");
    fs::create_dir_all(root.join("public")).unwrap();
    fs::create_dir_all(root.join(".repograph/packs")).unwrap();
    fs::write(root.join("package.json"), "{}").unwrap();
    fs::write(root.join("public/icon.svg"), "<svg/>").unwrap();
    fs::write(root.join("index.html"), r#"<img src="/icon.svg"><img src="/icon.svg">"#).unwrap();
    fs::write(root.join("repograph.toml"), "use=['godot']").unwrap();
    fs::write(root.join("project.godot"), "").unwrap();
    fs::write(root.join(".repograph/packs/suggestions.toml"), "[pack]\nname='suggestions'\nlabel='Detected'\ndescription='No matching files'\ndetect=['package.json']\n[kinds]\nunseen='image'\n").unwrap();
    let prefs = home.join("data/repograph/pack-dismissals.json");
    fs::create_dir_all(prefs.parent().unwrap()).unwrap();
    rustix::fs::mkfifoat(rustix::fs::CWD, &prefs, rustix::fs::Mode::RUSR | rustix::fs::Mode::WUSR).unwrap();
    tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async {
        let (addr, server) = serve(&root, true).await;
        let mut gate = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                match fs::OpenOptions::new().write(true).custom_flags(rustix::fs::OFlags::NONBLOCK.bits() as i32).open(&prefs) {
                    Ok(writer) => break writer,
                    Err(e) if e.raw_os_error() == Some(rustix::io::Errno::NXIO.raw_os_error()) => tokio::time::sleep(Duration::from_millis(5)).await,
                    Err(e) => panic!("{e}"),
                }
            }
        }).await.unwrap();
        fs::remove_file(&prefs).unwrap();
        assert_eq!(tokio::time::timeout(Duration::from_secs(2), send(addr, "GET", "/api/overview", "", "")).await.unwrap().status, 200);
        assert_eq!(get(addr, "/api/packs/suggestions").await["pending"], true);
        let list = get(addr, "/api/plugins").await;
        let candidate = |p: &Value, name: &str| p["packs"].as_array().unwrap().iter().find(|p| p["name"] == name).unwrap().clone();
        assert_eq!(candidate(&list, "web-public")["impact"], Value::Null);
        gate.write_all(b"{}").unwrap();
        drop(gate);
        let suggested = complete(addr).await;
        assert_eq!(suggested.as_array().unwrap().len(), 1);
        assert_eq!(suggested[0]["name"], "web-public");
        assert_eq!(suggested[0]["impact"]["broken_refs_resolved"], json!({"count":2,"examples":["index.html"]}));
        let list = get(addr, "/api/plugins").await;
        assert!(candidate(&list, "suggestions")["impact"].as_object().unwrap().values().all(|m| m["count"] == 0));
        assert!(candidate(&list, "godot")["impact"].is_null());
        assert_eq!(send(addr, "PUT", "/api/packs/web-public", "", r#"{"choice":true}"#).await.status, 403);
        dismiss(addr, true).await;
        assert_eq!(complete(addr).await, json!([]));
        server.abort();
        let (addr, server) = serve(&root, false).await;
        assert_eq!(complete(addr).await, json!([]));
        assert_eq!(candidate(&get(addr, "/api/plugins").await, "web-public")["dismissed"], true);
        dismiss(addr, false).await;
        assert_eq!(complete(addr).await[0]["name"], "web-public");
        assert_eq!(send(addr, "PUT", "/api/packs/web-public", "", r#"{"choice":true}"#).await.status, 200);
        assert_eq!(complete(addr).await, json!([]));
        let on = send(addr, "PUT", "/api/packs/suggestions", "", r#"{"choice":true}"#).await;
        assert_eq!(on.status, 200);
        assert!(on.json().as_array().unwrap().iter().any(|p| p["name"] == "suggestions" && p["enabled"] == true));
        server.abort();
    });
}

#[tokio::test]
async fn visual_pack_is_suggested_for_observed_changes_not_merely_detected_files() {
    let root = tempfile::tempdir().unwrap();
    fs::write(root.path().join("sample.glb"), "model").unwrap();
    let (addr, task) = serve(root.path(), true).await;
    assert_eq!(complete(addr).await, json!([]));
    task.abort();
    let path = "sample-albedo.png";
    fs::write(root.path().join(path), "image").unwrap();
    let (addr, task) = serve(root.path(), true).await;
    let list = complete(addr).await;
    let pack = list.as_array().unwrap().iter().find(|p| p["name"] == "visual-assets").unwrap();
    for metric in ["cover_priority_changed", "set_keys_changed", "set_roles_changed"] {
        assert_eq!(pack["impact"][metric], json!({"count":1,"examples":[path]}));
    }
    task.abort();
}
