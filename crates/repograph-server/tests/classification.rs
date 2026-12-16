mod common;
use common::send;
use serde_json::{Value, json};
use std::fs;
#[test]
fn http_annotations_coverage_and_bulk_review_share_revision_and_readonly_rules() {
    let d = tempfile::tempdir().unwrap();
    let r = d.path();
    fs::create_dir(r.join("docs")).unwrap();
    fs::write(r.join("docs/a.md"), "# A\n").unwrap();
    fs::write(
        r.join("repograph.toml"),
        "[[taxonomy.docs]]\nid='guide'\nlabel='Guide'\n",
    )
    .unwrap();
    let ext = tempfile::tempdir().unwrap();
    let path = ext.path().join("catalog.json");
    fs::write(&path,json!({"version":2,"planned":[],"assets":{},"docs":{"docs/a.md":{"category":null,"category_source":null,"maturity":null,"maturity_source":null,"note":"","updated_at":"2026-01-01T00:00:00Z","suggestion":{"category":"guide","maturity":"settled","tags":[],"needs_vision":false,"reason":"published","confidence":0.8,"by":"bot","at":"2026-01-01T00:00:00Z"}}}}).to_string()).unwrap();
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = l.local_addr().unwrap();
            let router =
                repograph_server::router(r.into(), None, Some(&path), addr.port(), false, None).unwrap();
            let srv = tokio::spawn(repograph_server::listen(l, router));
            let get = |url| async move { send(addr, "GET", url, "", "").await.json() };
            let t = get("/api/taxonomy").await;
            assert_eq!(t["counts"]["docs"]["suggested"], 1);
            assert_eq!(get("/api/units").await, json!({"types":[]}));
            let body = json!({"paths":["docs/a.md","docs/a.md"]}).to_string();
            let a = send(addr, "POST", "/api/suggestions/accept", "", &body).await;
            assert_eq!(a.status, 200);
            let a = a.json();
            assert_eq!(a["item"], json!({"accepted":["docs/a.md"],"skipped":[]}));
            let row = &get("/api/docs").await["docs"][0];
            assert_eq!(row["maturity"], "settled");
            assert_eq!(row["category_source"], "agent");
            assert_eq!(row["suggestion"], Value::Null);
            let u = "/api/catalog/doc?path=docs/a.md";
            assert_eq!(
                send(
                    addr,
                    "PATCH",
                    u,
                    "If-Match: empty\r\n",
                    r#"{"maturity":"discussing"}"#
                )
                .await
                .status,
                409
            );
            assert_eq!(
                send(addr, "PATCH", u, "", r#"{"category":"not-a-node"}"#)
                    .await
                    .status,
                400
            );
            let patch = send(addr, "PATCH", u, "", r#"{"maturity":"discussing"}"#)
                .await
                .json();
            assert_eq!(patch["item"]["maturity_source"], "human");
            assert_eq!(
                get("/api/doc?path=docs/a.md").await["maturity"],
                "discussing"
            );
            let dismiss = send(addr, "POST", "/api/suggestions/dismiss", "", &body)
                .await
                .json();
            assert_eq!(dismiss["revision"], patch["revision"]);
            assert_eq!(dismiss["item"]["skipped"][0]["reason"], "no_suggestion");
            srv.abort();
            let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let a = l.local_addr().unwrap();
            let router =
                repograph_server::router(r.into(), None, Some(&path), a.port(), true, None).unwrap();
            let srv = tokio::spawn(repograph_server::listen(l, router));
            for (m, u) in [
                ("PATCH", u),
                ("POST", "/api/suggestions/accept"),
                ("POST", "/api/suggestions/dismiss"),
                ("POST", "/api/suggestions/batch"),
            ] {
                assert_eq!(send(a, m, u, "", "{}").await.status, 403);
            }
            srv.abort();
        });
    assert_eq!(fs::read_to_string(r.join("docs/a.md")).unwrap(), "# A\n");
    assert!(!r.join(".repograph").exists());
}

#[test]
fn suggestion_batch_is_one_atomic_undo_for_sets_and_files() {
    use repograph_core::api::{AssetMeta, CatalogFile};
    for action in ["accept", "dismiss"] {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::write(root.join("repograph.toml"), "[[taxonomy.assets]]\nid='art'\nlabel='Art'\n").unwrap();
        let mut catalog = CatalogFile::default();
        let suggestion = json!({"category":"art","maturity":null,"tags":[],"reason":"test","confidence":0.9,"needs_vision":false,"by":"agent","at":"now"});
        for path in ["one.png", "two.png", "three.png", "four.png", "loose.png"] {
            fs::write(root.join(path), b"image").unwrap();
            catalog.assets.insert(path.into(), AssetMeta {
                suggestion: Some(serde_json::from_value(suggestion.clone()).unwrap()),
                ..AssetMeta::default()
            });
        }
        for (id, members) in [("set-first", ["one.png", "two.png"]), ("set-second", ["three.png", "four.png"])] {
            catalog.sets.insert(id.into(), serde_json::from_value(json!({"id":id,"title":id,"state":"proposed","category":"art","members":members,"cover":null,"roles":{},"note":"","reason":"test","confidence":0.9,"by":"agent","created_at":"now","updated_at":"now"})).unwrap());
        }
        let path = root.join("catalog.json");
        fs::write(&path, serde_json::to_vec(&catalog).unwrap()).unwrap();
        tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let router = repograph_server::router(root.into(), None, Some(&path), addr.port(), false, None).unwrap();
            let server = tokio::spawn(repograph_server::listen(listener, router));
            let initial = send(addr, "GET", "/api/catalog/planned", "", "").await.json();
            let before: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
            let header = format!("If-Match: \"{}\"\r\n", initial["revision"].as_str().unwrap());
            let body = json!({"action":action,"sets":["set-first","set-second"],"paths":if action == "dismiss" { vec!["loose.png","one.png","three.png","missing.png"] } else { vec!["loose.png","missing.png"] }}).to_string();
            assert_eq!(send(addr, "POST", "/api/suggestions/batch", "If-Match: stale\r\n", &body).await.status, 409);
            let invalid = json!({"action":action,"sets":["set-first","missing-set"],"paths":["loose.png"]}).to_string();
            assert_eq!(send(addr, "POST", "/api/suggestions/batch", &header, &invalid).await.status, 409);
            assert_eq!(serde_json::from_slice::<Value>(&fs::read(&path).unwrap()).unwrap(), before);
            let response = send(addr, "POST", "/api/suggestions/batch", &header, &body).await;
            assert_eq!(response.status, 200);
            let result = response.json();
            assert_eq!(result["item"], json!({"groups":2,"files":if action == "dismiss" { 3 } else { 1 },"skipped":[{"path":"missing.png","reason":"not_found"}]}));
            let changed: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
            assert!(changed["assets"]["loose.png"]["suggestion"].is_null());
            if action == "accept" {
                assert_eq!(changed["sets"]["set-first"]["state"], "confirmed");
                assert_eq!(changed["sets"]["set-second"]["state"], "confirmed");
                assert!(changed["assets"]["one.png"]["suggestion"].is_null());
            } else {
                assert!(changed["sets"]["set-first"].is_null());
                assert!(changed["sets"]["set-second"].is_null());
                assert!(changed["assets"]["one.png"]["suggestion"].is_null());
                assert!(changed["assets"]["three.png"]["suggestion"].is_null());
                assert!(changed["assets"]["one.png"]["category"].is_null());
                assert_eq!(changed["assets"]["two.png"], before["assets"]["two.png"]);
                assert_eq!(changed["assets"]["four.png"], before["assets"]["four.png"]);
            }
            let undo_header = format!("If-Match: \"{}\"\r\n", result["revision"].as_str().unwrap());
            assert_eq!(send(addr, "POST", "/api/undo", &undo_header, "{}").await.status, 200);
            assert_eq!(serde_json::from_slice::<Value>(&fs::read(&path).unwrap()).unwrap(), before);
            server.abort();
        });
    }
}

#[test]
fn gallery_suggestion_subtree_matches_taxonomy_counts_and_combines_with_filters() {
    use repograph_core::api::{AssetMeta, CatalogFile};
    let d = tempfile::tempdir().unwrap();
    let r = d.path();
    fs::create_dir(r.join("build")).unwrap();
    fs::write(r.join("repograph.toml"), "[scan]\ngitignore=false\n[taxonomy]\nassets=[{id='art',label='Art'},{id='art/icon',label='Icons'},{id='artist',label='Artists'}]").unwrap();
    let mut c = CatalogFile::default();
    for (file, category) in [
        ("leaf.png", Some("art/icon")),
        ("node.png", Some("art")),
        ("other.png", Some("artist")),
        ("visual.png", None),
        ("build/noise.png", Some("art/icon")),
    ] {
        fs::write(r.join(file), "").unwrap();
        let mut m = AssetMeta {
            suggestion: Some(serde_json::from_value(json!({"category":category,"maturity":null,"tags":[],"needs_vision":category.is_none(),"reason":"review","confidence":0.8,"by":"bot","at":"now"})).unwrap()),
            ..Default::default()
        };
        if file == "leaf.png" {
            m.tags.push("round".into());
        }
        c.assets.insert(file.into(), m);
    }
    fs::write(r.join("absent.png"), "").unwrap();
    let ext = tempfile::tempdir().unwrap();
    let catalog = ext.path().join("catalog.json");
    fs::write(&catalog, serde_json::to_vec(&c).unwrap()).unwrap();
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let router =
                repograph_server::router(r.into(), None, Some(&catalog), addr.port(), false, None)
                    .unwrap();
            let server = tokio::spawn(repograph_server::listen(listener, router));
            let get = |url| async move { send(addr, "GET", url, "", "").await.json() };
            let art = get("/api/assets?suggestion=art").await;
            assert_eq!(art["total"], 2);
            assert_eq!(art["items"][0]["path"], "leaf.png");
            assert_eq!(art["items"][1]["path"], "node.png");
            assert_eq!(
                art["total"],
                get("/api/taxonomy").await["assets"][0]["suggested"]
            );
            let filtered =
                get("/api/assets?suggestion=art&category=_none&tag=round&suggested=1").await;
            assert_eq!(filtered["total"], 1);
            assert_eq!(filtered["items"][0]["path"], "leaf.png");
            let visual = get("/api/assets?suggestion=_none").await;
            assert_eq!(visual["total"], 1);
            assert_eq!(visual["items"][0]["path"], "visual.png");
            server.abort();
        });
}

#[test]
fn taxonomy_unjudged_previews_follow_live_classification_changes() {
    let d = tempfile::tempdir().unwrap();
    let r = d.path();
    fs::write(
        r.join("repograph.toml"),
        "[taxonomy]\nassets=[{id='art',label='Art'}]\ndocs=[{id='spec',label='Spec'}]",
    ).unwrap();
    fs::write(r.join("a.png"), "").unwrap();
    fs::write(r.join("a.md"), "# Sample title\n\nA useful excerpt.").unwrap();
    let ext = tempfile::tempdir().unwrap();
    let catalog = ext.path().join("catalog.json");
    fs::write(
        &catalog,
        serde_json::to_vec(&repograph_core::api::CatalogFile::default()).unwrap(),
    ).unwrap();
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let router = repograph_server::router(r.into(), None, Some(&catalog), addr.port(), false, None).unwrap();
            let server = tokio::spawn(repograph_server::listen(listener, router));
            let get = |url| async move { send(addr, "GET", url, "", "").await.json() };
            let taxonomy = get("/api/taxonomy").await;
            assert_eq!(taxonomy["counts"]["assets"]["unjudged"], 1);
            assert_eq!(taxonomy["counts"]["docs"]["unjudged"], 1);
            assert_eq!(taxonomy["unjudged_previews"]["asset_counts"], json!({"image":1}));
            let listed_assets = get("/api/assets").await;
            assert_eq!(
                taxonomy["unjudged_previews"]["assets"],
                json!([{"path":"a.png","kind":"image","mtime":listed_assets["items"][0]["mtime"]}])
            );
            assert_eq!(
                taxonomy["unjudged_previews"]["docs"],
                json!([{"path":"a.md","title":"Sample title","excerpt":"A useful excerpt."}])
            );
            let asset = send(addr, "PATCH", "/api/catalog/asset?path=a.png", "", r#"{"category":"art"}"#).await;
            assert_eq!(asset.status, 200);
            let taxonomy = get("/api/taxonomy").await;
            assert_eq!(taxonomy["counts"]["assets"]["unjudged"], 0);
            assert_eq!(taxonomy["unjudged_previews"]["asset_counts"], json!({}));
            assert_eq!(taxonomy["unjudged_previews"]["assets"], json!([]));
            assert_eq!(taxonomy["counts"]["docs"]["unjudged"], 1);
            assert_eq!(taxonomy["unjudged_previews"]["docs"].as_array().unwrap().len(), 1);
            let doc = send(addr, "PATCH", "/api/catalog/doc?path=a.md", "", r#"{"category":"spec"}"#).await;
            assert_eq!(doc.status, 200);
            let taxonomy = get("/api/taxonomy").await;
            assert_eq!(taxonomy["counts"]["docs"]["unjudged"], 0);
            assert_eq!(taxonomy["unjudged_previews"], json!({"asset_counts":{},"assets":[],"docs":[]}));
            server.abort();
        });
}
