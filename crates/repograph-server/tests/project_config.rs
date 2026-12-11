mod common;
use common::send;
use serde_json::{Value, json};
use std::{fs, net::SocketAddr, path::Path};

struct Server {
    addr: SocketAddr,
    task: tokio::task::JoinHandle<std::io::Result<()>>,
}
impl Drop for Server {
    fn drop(&mut self) {
        self.task.abort();
    }
}
impl Server {
    async fn start(root: &Path, catalog: &Path) -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let router =
            repograph_server::router(root.into(), None, Some(catalog), addr.port(), false, None)
                .unwrap();
        let task = tokio::spawn(repograph_server::listen(listener, router));
        let server = Self { addr, task };
        server.api("GET", "/api/overview", Value::Null, 200).await;
        server
    }
    async fn api(&self, method: &str, uri: &str, data: Value, status: u16) -> Value {
        let r = send(self.addr, method, uri, "", &data.to_string()).await;
        assert_eq!(r.status, status, "{method} {uri}: {}", String::from_utf8_lossy(&r.body));
        r.json()
    }
}

#[tokio::test]
async fn first_organize_edit_creates_a_config_beside_the_external_catalog() {
    let repo = tempfile::tempdir().unwrap();
    let data = tempfile::tempdir().unwrap();
    let root = repo.path();
    fs::write(root.join("pic.png"), b"png").unwrap();
    fs::write(root.join("notes.md"), "# Notes\n").unwrap();
    let catalog = data.path().join("fixture").join("catalog.json");
    let companion = catalog.with_file_name("repograph.toml");
    fs::create_dir_all(catalog.parent().unwrap()).unwrap();
    let s = Server::start(root, &catalog).await;
    let meta = s.api("GET", "/api/meta", Value::Null, 200).await;
    assert_eq!(meta["config_creatable"], true);
    assert_eq!(meta["taxonomy_editable"], false);
    assert_eq!(meta["config_home"], json!(companion));
    s.api("POST", "/api/taxonomy/assets", json!({"label": "Art", "parent": null}), 403).await;
    s.api("PATCH", "/api/catalog/asset?path=pic.png", json!({"review_note": "before config"}), 200).await;

    let created = s.api("POST", "/api/project/config", json!({"location": "data"}), 201).await;
    assert_eq!(created["path"], json!(companion));
    let meta = s.api("GET", "/api/meta", Value::Null, 200).await;
    assert_eq!(meta["taxonomy_editable"], true);
    assert_eq!(meta["config_creatable"], false);
    assert_eq!(meta["config_source"], "external");
    s.api("POST", "/api/project/config", json!({"location": "repo"}), 409).await;

    s.api("POST", "/api/taxonomy/assets", json!({"label": "Art", "parent": null}), 201).await;
    s.api("POST", "/api/taxonomy/docs", json!({"label": "Guides", "parent": null}), 201).await;
    s.api("PATCH", "/api/catalog/doc?path=notes.md", json!({"category": "guides"}), 200).await;
    let text = fs::read_to_string(&companion).unwrap();
    assert!(text.contains("id = \"art\"") && text.contains("id = \"guides\""), "{text}");
    let taxonomy = s.api("GET", "/api/taxonomy", Value::Null, 200).await;
    assert_eq!(taxonomy["docs"][0]["id"], "guides");

    for _ in 0..4 {
        s.api("POST", "/api/undo", json!({}), 200).await;
    }
    assert!(!catalog.exists(), "undo should reach the catalog write made before the config existed");
    assert_eq!(fs::read_to_string(&companion).unwrap(), "");
    assert!(!root.join("repograph.toml").exists() && !root.join(".repograph").exists());
    drop(s);

    fs::write(&companion, "[[taxonomy.assets]]\nid = \"kept\"\nlabel = \"Kept\"\n").unwrap();
    let reopened = Server::start(root, &catalog).await;
    let meta = reopened.api("GET", "/api/meta", Value::Null, 200).await;
    assert_eq!(meta["config_path"], json!(companion.canonicalize().unwrap()));
    let taxonomy = reopened.api("GET", "/api/taxonomy", Value::Null, 200).await;
    assert_eq!(taxonomy["assets"][0]["id"], "kept");
}

#[tokio::test]
async fn repo_location_writes_the_root_config_and_in_repo_catalogs_offer_only_that() {
    let repo = tempfile::tempdir().unwrap();
    let root = repo.path();
    fs::write(root.join("pic.png"), b"png").unwrap();
    let catalog = root.join(".repograph/catalog.json");
    fs::create_dir_all(catalog.parent().unwrap()).unwrap();
    let s = Server::start(root, &catalog).await;
    let meta = s.api("GET", "/api/meta", Value::Null, 200).await;
    assert_eq!(meta["config_home"], Value::Null);
    s.api("POST", "/api/project/config", json!({"location": "data"}), 400).await;
    s.api("POST", "/api/project/config", json!({"location": "repo"}), 201).await;
    s.api("POST", "/api/taxonomy/assets", json!({"label": "Art", "parent": null}), 201).await;
    let text = fs::read_to_string(root.join("repograph.toml")).unwrap();
    assert!(text.contains("id = \"art\""), "{text}");
    assert_eq!(s.api("GET", "/api/meta", Value::Null, 200).await["config_source"], "repo");
}

#[tokio::test]
async fn key_docs_are_set_and_undone_in_the_project_config() {
    let repo = tempfile::tempdir().unwrap();
    let data = tempfile::tempdir().unwrap();
    let root = repo.path();
    fs::write(root.join("guide.md"), "# Guide\n").unwrap();
    fs::write(root.join("notes.md"), "# Notes\n").unwrap();
    let catalog = data.path().join("fixture/catalog.json");
    fs::create_dir_all(catalog.parent().unwrap()).unwrap();
    let s = Server::start(root, &catalog).await;
    s.api("PUT", "/api/project/key-docs", json!({"paths": ["guide.md"]}), 403).await;
    s.api("POST", "/api/project/config", json!({"location": "data"}), 201).await;
    s.api("PUT", "/api/project/key-docs", json!({"paths": ["missing.md"]}), 400).await;
    let saved = s.api("PUT", "/api/project/key-docs", json!({"paths": ["guide.md", "notes.md", "guide.md"]}), 200).await;
    assert_eq!(saved["item"]["paths"], json!(["guide.md", "notes.md"]));
    let overview = s.api("GET", "/api/overview", Value::Null, 200).await;
    let titles: Vec<_> = overview["project"]["key_docs"].as_array().unwrap().iter().map(|d| d["title"].clone()).collect();
    assert_eq!(titles, [json!("Guide"), json!("Notes")]);
    s.api("POST", "/api/undo", json!({}), 200).await;
    let overview = s.api("GET", "/api/overview", Value::Null, 200).await;
    assert_eq!(overview["project"]["key_docs"], json!([]));
    assert!(!root.join("repograph.toml").exists());
}

#[tokio::test]
async fn skipped_folders_are_included_in_the_scan_and_undone() {
    let repo = tempfile::tempdir().unwrap();
    let data = tempfile::tempdir().unwrap();
    let root = repo.path();
    fs::write(root.join(".gitignore"), "vendor/\n").unwrap();
    fs::create_dir_all(root.join("vendor")).unwrap();
    fs::write(root.join("vendor/lib.md"), "# Lib\n").unwrap();
    fs::write(root.join("notes.md"), "# Notes\n").unwrap();
    let catalog = data.path().join("fixture/catalog.json");
    fs::create_dir_all(catalog.parent().unwrap()).unwrap();
    let s = Server::start(root, &catalog).await;
    let skipped = json!([{"path": "vendor", "source": ".gitignore", "line": 1}]);
    assert_eq!(s.api("GET", "/api/overview", Value::Null, 200).await["ignored_dirs"], skipped);
    s.api("POST", "/api/project/scan-include", json!({"path": "vendor"}), 403).await;
    s.api("POST", "/api/project/config", json!({"location": "data"}), 201).await;
    s.api("POST", "/api/project/scan-include", json!({"path": "notes.md"}), 400).await;
    let saved = s.api("POST", "/api/project/scan-include", json!({"path": "vendor"}), 200).await;
    assert_eq!(saved["item"]["include"], json!(["vendor"]));
    assert_eq!(s.api("GET", "/api/overview", Value::Null, 200).await["ignored_dirs"], json!([]));
    let tree = s.api("GET", "/api/tree?path=vendor", Value::Null, 200).await;
    assert_eq!(tree["children"][0]["path"], "vendor/lib.md");
    s.api("POST", "/api/undo", json!({}), 200).await;
    assert_eq!(s.api("GET", "/api/overview", Value::Null, 200).await["ignored_dirs"], skipped);
}
