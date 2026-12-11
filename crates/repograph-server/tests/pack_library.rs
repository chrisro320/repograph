mod common;
use common::send;
use repograph_core::config::UserPacks;
use serde_json::{Value, json};
use std::{fs, net::SocketAddr, path::PathBuf, process::Command};

const CASE: &str = "people_import_copy_and_remove_their_own_packs";

fn pack<'a>(list: &'a Value, name: &str) -> &'a Value {
    list.as_array().unwrap().iter().find(|p| p["name"] == name).unwrap()
}
fn text(name: &str, label: &str, extra: &str) -> String {
    format!("[pack]\nname='{name}'\nlabel='{label}'\ndescription=''\ndetect=[]\n{extra}")
}
fn input(content: &str, replace: bool) -> String {
    json!({"content": content, "replace": replace}).to_string()
}
async fn serve(root: PathBuf, read_only: bool) -> (SocketAddr, tokio::task::JoinHandle<std::io::Result<()>>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let app = repograph_server::router(root, None, None, addr.port(), read_only, None).unwrap();
    (addr, tokio::spawn(repograph_server::listen(listener, app)))
}

#[test]
fn people_import_copy_and_remove_their_own_packs() {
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
    let library = repograph_core::platform::data_dir().unwrap().join("packs");
    assert!(library.starts_with(&home));
    let root = home.join("repo");
    fs::create_dir_all(root.join(".repograph/packs")).unwrap();
    UserPacks::open().unwrap().install(&text("team-notes", "團隊筆記", ""), false).unwrap();
    fs::write(root.join("repograph.toml"), "use=['team-notes']\n").unwrap();
    fs::write(root.join(".repograph/packs/shadowed.toml"), text("shadowed", "專案版", "")).unwrap();
    tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async {
        let (addr, server) = serve(root.clone(), false).await;
        let listed = send(addr, "GET", "/api/plugins", "", "").await.json();
        let notes = pack(&listed["packs"], "team-notes");
        assert_eq!([&notes["source"], &notes["enabled"]], [&json!("user"), &json!(true)]);
        assert_eq!(notes["path"], library.join("team-notes.toml").to_str().unwrap());
        let godot = pack(&listed["packs"], "godot");
        assert_eq!(godot["source"], "bundled");
        let bundled = fs::read_to_string(godot["path"].as_str().unwrap()).unwrap();

        let imported = send(addr, "POST", "/api/packs", "", &input(&text("shadowed", "個人版", ""), false)).await;
        assert_eq!(imported.status, 200);
        let imported = imported.json();
        assert!(imported["item"]["previous"].is_null());
        assert_eq!([&pack(&imported["packs"], "shadowed")["source"], &pack(&imported["packs"], "shadowed")["label"]], [&json!("project"), &json!("專案版")]);
        assert!(library.join("shadowed.toml").is_file());

        assert_eq!(send(addr, "POST", "/api/packs", "", &input(&text("shadowed", "改過", ""), false)).await.status, 409);
        let replaced = send(addr, "POST", "/api/packs", "", &input(&text("shadowed", "改過", ""), true)).await.json();
        assert_eq!(replaced["item"]["previous"], text("shadowed", "個人版", ""));
        assert_eq!(fs::read_to_string(library.join("shadowed.toml")).unwrap(), text("shadowed", "改過", ""));
        assert_eq!(send(addr, "POST", "/api/packs", "", &input("[pack]\nname='Bad Name'\nlabel='x'\ndescription=''\n", false)).await.status, 400);

        let broken = text("team-notes", "團隊筆記", "extends=['missing-pack']\n");
        assert_eq!(send(addr, "POST", "/api/packs", "", &input(&broken, true)).await.status, 400);
        assert_eq!(fs::read_to_string(library.join("team-notes.toml")).unwrap(), text("team-notes", "團隊筆記", ""));
        assert_eq!(send(addr, "DELETE", "/api/packs/team-notes", "", "").await.status, 400);
        assert!(library.join("team-notes.toml").is_file());

        let copied = send(addr, "POST", "/api/packs/godot/copy", "", "{}").await.json();
        assert_eq!(pack(&copied["packs"], "godot")["source"], "user");
        assert_eq!(fs::read_to_string(library.join("godot.toml")).unwrap(), bundled);
        assert_eq!(send(addr, "POST", "/api/packs/godot/copy", "", "{}").await.status, 400);
        let removed = send(addr, "DELETE", "/api/packs/godot", "", "").await.json();
        assert_eq!(removed["item"]["content"], bundled);
        assert_eq!(pack(&removed["packs"], "godot")["source"], "bundled");
        assert_eq!(send(addr, "DELETE", "/api/packs/unity", "", "").await.status, 404);
        server.abort();

        let (addr, server) = serve(root, true).await;
        assert_eq!(send(addr, "POST", "/api/packs", "", &input(&text("other", "其他", ""), false)).await.status, 403);
        assert_eq!(send(addr, "DELETE", "/api/packs/shadowed", "", "").await.status, 403);
        assert!(library.join("shadowed.toml").is_file());
        server.abort();
    });
}
