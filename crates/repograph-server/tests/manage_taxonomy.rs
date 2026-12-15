mod common;
use common::send;
use repograph_core::api::{AssetMeta, CatalogFile};
use serde_json::{Value, json};
use std::{fs, net::SocketAddr, path::PathBuf};

const CONFIG: &str = "# project header\n[project]\nname = 'Fixture'  # unrelated\n\n[[taxonomy.assets]]\nid='old'\nlabel='Old'\n\n[[taxonomy.assets]]\nid='old/leaf' # keep id comment\nlabel='Leaf'\n\n[[taxonomy.assets]]\nid='dest'\nlabel='Destination'\n\n[[taxonomy.rules]]\nscope='assets'\nglob='*.png'\ncategory='old/leaf' # keep rule comment\n\n[[taxonomy.docs]]\nid='guide'\nlabel='Guide' # unrelated doc\n";
struct Fixture {
    _dir: tempfile::TempDir,
    addr: SocketAddr,
    config: PathBuf,
    catalog: PathBuf,
    server: tokio::task::JoinHandle<std::io::Result<()>>,
}
impl Drop for Fixture {
    fn drop(&mut self) {
        self.server.abort();
    }
}
impl Fixture {
    async fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let config = root.join("repograph.toml");
        let catalog = root.join("catalog.json");
        fs::write(&config, CONFIG).unwrap();
        for p in ["one.png", "two.png", "loose.png"] {
            fs::write(root.join(p), b"").unwrap();
        }
        let mut c = CatalogFile::default();
        let suggestion = json!({"category":"old/leaf","maturity":null,"tags":[],"reason":"test","confidence":0.9,"needs_vision":false,"by":"agent","at":"now"});
        for path in ["one.png", "loose.png"] {
            c.assets.insert(
                path.into(),
                AssetMeta {
                    category: Some("old/leaf".into()),
                    category_source: Some(repograph_core::api::CatalogSource::Agent),
                    suggestion: Some(serde_json::from_value(suggestion.clone()).unwrap()),
                    ..AssetMeta::default()
                },
            );
        }
        c.sets.insert("set-abcd1234".into(),serde_json::from_value(json!({"id":"set-abcd1234","title":"One","state":"proposed","category":"old/leaf","members":["one.png","two.png"],"cover":null,"roles":{},"note":"","reason":"test","confidence":0.9,"by":"agent","created_at":"now","updated_at":"now"})).unwrap());
        fs::write(&catalog, serde_json::to_vec(&c).unwrap()).unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let router =
            repograph_server::router(root.into(), None, Some(&catalog), addr.port(), false, None)
                .unwrap();
        let server = tokio::spawn(repograph_server::listen(listener, router));
        Self {
            _dir: dir,
            config,
            catalog,
            addr,
            server,
        }
    }
    async fn api(&self, method: &str, uri: &str, data: Value, status: u16) -> Value {
        let r = send(self.addr, method, uri, "", &data.to_string()).await;
        assert_eq!(
            r.status,
            status,
            "{uri}: {}",
            String::from_utf8_lossy(&r.body)
        );
        r.json()
    }
    fn disk(&self) -> Value {
        serde_json::from_slice(&fs::read(&self.catalog).unwrap()).unwrap()
    }
}

#[tokio::test]
async fn reparent_and_delete_follow_the_subtree_without_reformatting_the_project() {
    let f = Fixture::new().await;
    f.api(
        "POST",
        "/api/taxonomy/assets",
        json!({"label":"Child","parent":"old"}),
        201,
    )
    .await;
    let text = fs::read_to_string(&f.config).unwrap();
    assert!(
        text.find("old/leaf").unwrap() < text.find("old/child").unwrap()
            && text.find("old/child").unwrap() < text.find("id='dest'").unwrap()
    );
    let edit = f
        .api(
            "PATCH",
            "/api/taxonomy/assets?id=old",
            json!({"label":"Renamed", "note":"boundary", "parent":"dest"}),
            200,
        )
        .await;
    assert_eq!(edit["item"]["id"], "dest/old");
    let text = fs::read_to_string(&f.config).unwrap();
    assert!(text.starts_with("# project header\n[project]\nname = 'Fixture'  # unrelated\n"));
    assert!(text.ends_with("[[taxonomy.docs]]\nid='guide'\nlabel='Guide' # unrelated doc\n"));
    assert!(text.contains("# keep id comment") && text.contains("# keep rule comment"));
    let c = f.disk();
    let m = &c["assets"]["loose.png"];
    assert_eq!(m["category"], "dest/old/leaf");
    assert_eq!(m["suggestion"]["category"], "dest/old/leaf");
    assert_eq!(c["sets"]["set-abcd1234"]["category"], "dest/old/leaf");
    let detail = f
        .api("GET", "/api/asset?path=two.png", Value::Null, 200)
        .await;
    assert_eq!(detail["category"], "dest/old/leaf");
    assert_eq!(detail["category_source"], "rule");
    let dropped = f
        .api("DELETE", "/api/taxonomy/assets?id=dest/old", json!({}), 200)
        .await;
    assert_eq!(dropped["item"]["id"], "dest");
    let c = f.disk();
    assert_eq!(c["assets"]["loose.png"]["suggestion"]["category"], "dest");
    assert_eq!(c["sets"]["set-abcd1234"]["category"], "dest");
    assert_eq!(
        f.api("GET", "/api/asset?path=two.png", Value::Null, 200)
            .await["category"],
        "dest"
    );
    assert!(
        f.api("DELETE", "/api/taxonomy/assets?id=dest", json!({}), 200)
            .await["item"]
            .is_null()
    );
    let c = f.disk();
    assert!(
        c["assets"]["loose.png"]["category"].is_null()
            && c["assets"]["loose.png"]["suggestion"].is_null()
    );
    assert!(c["sets"]["set-abcd1234"]["category"].is_null());
    assert!(
        !fs::read_to_string(&f.config)
            .unwrap()
            .contains("[[taxonomy.rules]]")
    );
}

#[tokio::test]
async fn move_confirms_a_proposal_and_members_follow_the_set() {
    let f = Fixture::new().await;
    let out = f
        .api(
            "POST",
            "/api/assets/move",
            json!({"category":"dest", "sets":["set-abcd1234"], "paths":["loose.png"]}),
            200,
        )
        .await;
    assert_eq!(out["item"]["moved"], 2);
    let c = f.disk();
    let set = &c["sets"]["set-abcd1234"];
    assert_eq!(set["state"], "confirmed");
    assert_eq!(set["category"], "dest");
    assert!(c["assets"]["one.png"]["suggestion"].is_null());
    assert!(c["assets"]["one.png"]["category"].is_null());
    let loose = &c["assets"]["loose.png"];
    assert_eq!(loose["category_source"], "human");
    assert_eq!(loose["category"], "dest");
    assert!(loose["suggestion"].is_null());
    for path in ["one.png", "two.png"] {
        let detail = f.api("GET", &format!("/api/asset?path={path}"), Value::Null, 200).await;
        assert_eq!(detail["category"], "dest");
        assert_eq!(detail["category_source"], "set");
    }
    let listed = f.api("GET", "/api/assets?category=dest&sets=collapse", Value::Null, 200).await;
    assert!(listed["items"].as_array().unwrap().iter().any(|item| item["set"]["id"] == "set-abcd1234"));
    let elsewhere = f.api("GET", "/api/assets?category=old%2Fleaf&sets=collapse", Value::Null, 200).await;
    assert!(!elsewhere["items"].as_array().unwrap().iter().any(|item| item["set"]["id"] == "set-abcd1234"));
    let again = f
        .api("POST", "/api/assets/move", json!({"category":"dest", "sets":["set-abcd1234"]}), 200)
        .await;
    assert_eq!(again["item"]["moved"], 0);
}

#[tokio::test]
async fn moving_a_confirmed_set_again_pulls_members_that_kept_their_own_category() {
    let f = Fixture::new().await;
    f.api("POST", "/api/assets/move", json!({"category":"dest", "sets":["set-abcd1234"]}), 200).await;
    f.api("POST", "/api/assets/move", json!({"category":"old", "paths":["one.png"]}), 200).await;
    assert_eq!(f.disk()["assets"]["one.png"]["category"], "old");
    let out = f
        .api("POST", "/api/assets/move", json!({"category":"dest", "sets":["set-abcd1234"]}), 200)
        .await;
    assert_eq!(out["item"]["moved"], 1);
    assert!(f.disk()["assets"]["one.png"]["category"].is_null());
    let renamed = f
        .api("PATCH", "/api/set?id=set-abcd1234", json!({"category":"old"}), 200)
        .await;
    assert!(renamed["revision"].is_string());
    let detail = f.api("GET", "/api/asset?path=one.png", Value::Null, 200).await;
    assert_eq!(detail["category"], "old");
    assert_eq!(detail["category_source"], "set");
}

#[tokio::test]
async fn undo_checks_the_callers_catalog_revision_before_consuming_the_step() {
    let f = Fixture::new().await;
    let path = "/api/catalog/asset?path=loose.png";
    let first = f.api("PATCH", path, json!({"review_note":"first"}), 200).await;
    let second = f.api("PATCH", path, json!({"review_note":"second"}), 200).await;
    let header = |result: &Value| format!("If-Match: \"{}\"\r\n", result["revision"].as_str().unwrap());
    let stale = send(f.addr, "POST", "/api/undo", &header(&first), "{}").await;
    assert_eq!(stale.status, 409);
    assert_eq!(f.disk()["assets"]["loose.png"]["review_note"], "second");
    let current = send(f.addr, "POST", "/api/undo", &header(&second), "{}").await;
    assert_eq!(current.status, 200);
    assert_eq!(current.json()["revision"], first["revision"]);
    assert_eq!(f.disk()["assets"]["loose.png"]["review_note"], "first");
}

#[tokio::test]
async fn undo_restores_exact_bytes_and_refuses_an_external_config_or_catalog_write() {
    let f = Fixture::new().await;
    f.api("GET", "/api/catalog/planned", Value::Null, 200).await;
    let cat = fs::read(&f.catalog).unwrap();
    let create = json!({"label":"單體", "parent":null,"paths":["loose.png"]});
    let path = "/api/taxonomy/assets";
    f.api("POST", path, create.clone(), 201).await;
    f.api("POST", "/api/undo", json!({}), 200).await;
    assert_eq!(fs::read(&f.catalog).unwrap(), cat);
    assert_eq!(fs::read_to_string(&f.config).unwrap(), CONFIG);
    f.api("POST", path, create, 201).await;
    let after = fs::read_to_string(&f.config).unwrap();
    let changed = fs::read(&f.catalog).unwrap();
    let external = format!("{after}# another writer\n");
    fs::write(&f.config, &external).unwrap();
    f.api("POST", "/api/undo", json!({}), 409).await;
    assert_eq!(fs::read(&f.catalog).unwrap(), changed);
    assert_eq!(fs::read_to_string(&f.config).unwrap(), external);
    fs::write(&f.config, &after).unwrap();
    f.api(
        "POST",
        "/api/classify/submit?by=other",
        json!({"items":[{"path":"loose.png","sha256":f.disk()["assets"]["loose.png"]["sha256"],"category":"dest","reason":"model","confidence":0.9}]}),
        200,
    )
    .await;
    let submitted = fs::read(&f.catalog).unwrap();
    assert_ne!(submitted, changed);
    f.api("POST", "/api/undo", json!({}), 409).await;
    assert_eq!(fs::read(&f.catalog).unwrap(), submitted);
    assert_eq!(fs::read_to_string(&f.config).unwrap(), after);
}
