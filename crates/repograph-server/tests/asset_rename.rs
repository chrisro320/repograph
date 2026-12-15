mod common;

use common::send;
use serde_json::{Value, json};
use std::{fs, net::SocketAddr, path::PathBuf};

struct Fixture {
    root: tempfile::TempDir,
    catalog_dir: tempfile::TempDir,
    addr: SocketAddr,
    server: tokio::task::JoinHandle<std::io::Result<()>>,
}
impl Drop for Fixture {
    fn drop(&mut self) { self.server.abort(); }
}
impl Fixture {
    async fn new(read_only: bool) -> Self {
        let root = tempfile::tempdir().unwrap();
        let catalog_dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(root.path().join("art")).unwrap();
        fs::create_dir_all(root.path().join("docs")).unwrap();
        fs::write(root.path().join("art/one.png"), "image one").unwrap();
        fs::write(root.path().join("art/two.jpg"), "image two").unwrap();
        fs::write(root.path().join("art/one.png.import"), "sidecar").unwrap();
        fs::write(root.path().join("art/one.xmp"), "stem sidecar").unwrap();
        fs::write(root.path().join("docs/links.md"), "![one](../art/one.png)\n").unwrap();
        fs::write(root.path().join("repograph.toml"), "use=['visual-assets']\n[cleanup]\nsidecars=['{path}.import', '{stem}.xmp']\n[zones.docs]\nlabel='Docs'\npaths=['docs']\nrole='canonical'\nagent_policy='read_first'\n").unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let catalog = catalog_dir.path().join("catalog.json");
        let router = repograph_server::router(root.path().into(), None, Some(&catalog), addr.port(), read_only, None).unwrap();
        let server = tokio::spawn(repograph_server::listen(listener, router));
        let fixture = Self { root, catalog_dir, addr, server };
        fixture.get("/api/assets").await;
        fixture
    }
    fn path(&self, path: &str) -> PathBuf { self.root.path().join(path) }
    async fn call(&self, method: &str, path: &str, revision: Option<&str>, body: Value, status: u16) -> Value {
        let headers = revision.map_or_else(String::new, |value| format!("If-Match: {value}\r\n"));
        let response = send(self.addr, method, path, &headers, &body.to_string()).await;
        let data = response.json();
        assert_eq!(response.status, status, "{method} {path}: {data}");
        data
    }
    async fn get(&self, path: &str) -> Value { self.call("GET", path, None, Value::Null, 200).await }
    async fn revision(&self) -> String { self.get("/api/catalog/planned").await["revision"].as_str().unwrap().to_owned() }
    async fn rename(&self, name: &str, revision: Option<&str>, status: u16) -> Value {
        self.call("POST", "/api/assets/rename", revision, json!({"path":"art/one.png", "name":name}), status).await
    }
}

#[tokio::test]
async fn rename_moves_asset_sidecar_catalog_membership_and_undo() {
    let f = Fixture::new(false).await;
    let revision = f.revision().await;
    let created = f.call("POST", "/api/sets", Some(&revision), json!({"title":"Set", "category":null, "paths":["art/one.png", "art/two.jpg"]}), 201).await;
    let id = created["item"]["id"].as_str().unwrap();
    let url = format!("/api/set?id={id}");
    let planned = f.call("POST", "/api/catalog/planned", created["revision"].as_str(),
        json!({"title":"Planned", "category":null, "target_path":"art/one.png"}), 201).await;
    let updated = f.call("PATCH", &url, planned["revision"].as_str(), json!({"cover":"art/one.png", "roles":{"art/one.png":"render"}}), 200).await;
    let marked = f.call("PATCH", "/api/catalog/asset?path=art%2Fone.png", updated["revision"].as_str(), json!({"review_note":"preserve me"}), 200).await;
    let before = fs::read(f.catalog_dir.path().join("catalog.json")).unwrap();
    let renamed = f.rename("changed.jpg", marked["revision"].as_str(), 200).await;
    assert_eq!(renamed["item"]["path"], "art/changed.jpg.png");
    assert_eq!(renamed["item"]["broken_refs"], 1);
    assert!(!f.path("art/one.png").exists());
    assert!(!f.path("art/one.png.import").exists());
    assert_eq!(fs::read(f.path("art/changed.jpg.png")).unwrap(), b"image one");
    assert_eq!(fs::read(f.path("art/changed.jpg.png.import")).unwrap(), b"sidecar");
    assert_eq!(fs::read(f.path("art/changed.jpg.xmp")).unwrap(), b"stem sidecar");
    let catalog: Value = serde_json::from_slice(&fs::read(f.catalog_dir.path().join("catalog.json")).unwrap()).unwrap();
    assert_eq!(catalog["assets"]["art/changed.jpg.png"]["review_note"], "preserve me");
    assert_eq!(catalog["planned"][0]["target_path"], "art/changed.jpg.png");
    assert!(catalog["assets"].get("art/one.png").is_none());
    assert!(catalog["sets"][id]["members"].as_array().unwrap().contains(&json!("art/changed.jpg.png")));
    assert_eq!(catalog["sets"][id]["cover"], "art/changed.jpg.png");
    assert_eq!(catalog["sets"][id]["roles"]["art/changed.jpg.png"], "render");
    let undone = f.call("POST", "/api/undo", renamed["revision"].as_str(), json!({}), 200).await;
    assert_eq!(undone["files"], true);
    assert_eq!(fs::read(f.path("art/one.png")).unwrap(), b"image one");
    assert_eq!(fs::read(f.path("art/one.png.import")).unwrap(), b"sidecar");
    assert_eq!(fs::read(f.path("art/one.xmp")).unwrap(), b"stem sidecar");
    assert!(!f.path("art/changed.jpg.png").exists());
    assert!(!f.path("art/changed.jpg.png.import").exists());
    assert_eq!(fs::read(f.catalog_dir.path().join("catalog.json")).unwrap(), before);
}

#[tokio::test]
async fn rename_rejects_invalid_names_conflicts_stale_revisions_and_read_only() {
    let f = Fixture::new(false).await;
    let revision = f.revision().await;
    for name in ["", " ", ".", "..", "a..b", "a/b", "a\\b", "CON", "NUL.txt", "a\n"] {
        f.rename(name, Some(&revision), 400).await;
    }
    f.rename("other", None, 400).await;
    f.rename("other", Some("stale"), 409).await;
    fs::write(f.path("art/occupied.png"), "keep").unwrap();
    f.rename("occupied", Some(&revision), 409).await;
    fs::write(f.path("art/side.png.import"), "keep sidecar").unwrap();
    f.rename("side", Some(&revision), 409).await;
    fs::write(f.path("art/aux.xmp"), "keep xmp").unwrap();
    f.rename("aux", Some(&revision), 400).await;
    fs::write(f.path("art/target.xmp"), "keep xmp").unwrap();
    f.rename("target", Some(&revision), 409).await;
    assert_eq!(fs::read(f.path("art/one.png")).unwrap(), b"image one");
    assert_eq!(fs::read(f.path("art/one.png.import")).unwrap(), b"sidecar");
    let readonly = Fixture::new(true).await;
    readonly.rename("new", Some(&readonly.revision().await), 403).await;
}

#[tokio::test]
async fn successive_file_only_renames_each_undo_without_losing_the_prior_step() {
    let f = Fixture::new(false).await;
    let first = f.rename("new", Some(&f.revision().await), 200).await;
    let second = f.call("POST", "/api/assets/rename", first["revision"].as_str(),
        json!({"path":"art/new.png", "name":"newer"}), 200).await;
    assert_eq!(fs::read(f.path("art/newer.png")).unwrap(), b"image one");
    assert_eq!(f.call("POST", "/api/undo", second["revision"].as_str(), json!({}), 200).await["files"], true);
    assert_eq!(fs::read(f.path("art/new.png")).unwrap(), b"image one");
    assert_eq!(f.call("POST", "/api/undo", first["revision"].as_str(), json!({}), 200).await["files"], true);
    assert_eq!(fs::read(f.path("art/one.png")).unwrap(), b"image one");
    assert_eq!(fs::read(f.path("art/one.png.import")).unwrap(), b"sidecar");
    assert_eq!(fs::read(f.path("art/one.xmp")).unwrap(), b"stem sidecar");
}

#[cfg(unix)]
#[tokio::test]
async fn rename_undo_refuses_a_replaced_parent_symlink() {
    use std::os::unix::fs::symlink;
    let f = Fixture::new(false).await;
    let renamed = f.rename("new", Some(&f.revision().await), 200).await;
    fs::rename(f.path("art"), f.path("held")).unwrap();
    let external = tempfile::tempdir().unwrap();
    symlink(external.path(), f.path("art")).unwrap();
    f.call("POST", "/api/undo", renamed["revision"].as_str(), json!({}), 409).await;
    assert_eq!(fs::read(f.path("held/new.png")).unwrap(), b"image one");
    assert_eq!(fs::read_dir(external.path()).unwrap().count(), 0);
}

#[tokio::test]
async fn rename_undo_refuses_occupied_or_modified_files_without_moving_anything() {
    let f = Fixture::new(false).await;
    let renamed = f.rename("new", Some(&f.revision().await), 200).await;
    fs::write(f.path("art/one.png"), "occupied").unwrap();
    f.call("POST", "/api/undo", renamed["revision"].as_str(), json!({}), 409).await;
    assert_eq!(fs::read(f.path("art/new.png")).unwrap(), b"image one");
    assert_eq!(fs::read(f.path("art/new.png.import")).unwrap(), b"sidecar");
    fs::remove_file(f.path("art/one.png")).unwrap();
    fs::write(f.path("art/new.png.import"), "changed").unwrap();
    f.call("POST", "/api/undo", renamed["revision"].as_str(), json!({}), 409).await;
    assert_eq!(fs::read(f.path("art/new.png")).unwrap(), b"image one");
    assert!(!f.path("art/one.png").exists());
}
