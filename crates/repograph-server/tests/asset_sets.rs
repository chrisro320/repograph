mod common;
use common::send;
use serde_json::{Value, json};
use std::fs;

#[test]
fn manual_set_lifecycle_revision_queue_and_read_only_protection() {
    let repo = tempfile::tempdir().unwrap();
    let ext = tempfile::tempdir().unwrap();
    let cat = ext.path().join("catalog.json");
    for p in ["a.glb", "b.png", "c-concept.png"] {
        fs::write(repo.path().join(p), p).unwrap();
    }
    fs::write(
        repo.path().join("repograph.toml"),
        "use=['visual-assets']\n[[taxonomy.assets]]\nid='art'\nlabel='Art'\n[[taxonomy.assets]]\nid='art/device'\nlabel='Device'\n",
    )
    .unwrap();
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = l.local_addr().unwrap();
            let app =
                repograph_server::router(repo.path().into(), None, Some(&cat), addr.port(), false, None)
                    .unwrap();
            let server = tokio::spawn(repograph_server::listen(l, app));
            let post =
                r#"{"title":"Device","category":"art/device","paths":["a.glb","b.png","c-concept.png"]}"#;
            let created = send(addr, "POST", "/api/sets", "If-Match: empty\r\n", post).await;
            assert_eq!(created.status, 201);
            let c = created.json();
            assert_eq!(c["revision"], c["item"]["revision"]);
            assert_eq!(c["item"]["cover_path"], "c-concept.png");
            let id = c["item"]["id"].as_str().unwrap();
            let u = format!("/api/set?id={id}");
            assert_eq!(
                send(addr, "GET", "/api/sets?state=confirmed&q=a.glb", "", "")
                    .await
                    .json()["items"][0]["id"],
                id
            );
            let collapsed = send(addr, "GET", "/api/assets?sets=collapse&kind=model", "", "")
                .await
                .json();
            assert_eq!(collapsed["total"], 1);
            assert_eq!(collapsed["items"][0]["path"], "a.glb");
            assert_eq!(collapsed["items"][0]["set"]["previews"], json!([]));
            assert_eq!(collapsed["items"][0]["set"]["kinds"], json!(["model"]));
            assert_eq!(collapsed["items"][0]["set"]["size"], 3);
            assert_eq!(collapsed["items"][0]["set"]["matching_size"], 1);
            assert_eq!(collapsed["items"][0]["set"]["matching_members"], json!(["a.glb"]));
            assert_eq!(
                send(addr, "GET", "/api/assets?category=art", "", "")
                    .await
                    .json()["total"],
                3
            );
            assert_eq!(
                send(addr, "GET", "/api/assets?category=art&descendants=0", "", "")
                    .await.json()["total"],
                0
            );
            assert_eq!(
                send(addr, "GET", "/api/assets?category=art%2Fdevice&descendants=0", "", "")
                    .await.json()["total"],
                3
            );
            assert_eq!(send(addr, "GET", "/api/assets?descendants=bad", "", "").await.status, 400);
            assert_eq!(
                send(addr, "GET", &u, "", "").await.json()["state"],
                "confirmed"
            );
            let confirm = format!("/api/set/confirm?id={id}");
            assert_eq!(
                send(addr, "POST", &confirm, "", "{}").await.json()["revision"],
                c["revision"]
            );
            assert_eq!(
                send(
                    addr,
                    "PATCH",
                    &u,
                    "If-Match: empty\r\n",
                    r#"{"title":"Changed"}"#
                )
                .await
                .status,
                409
            );
            assert_eq!(
                send(addr, "PATCH", &u, "", r#"{"roles":{"x.png":"concept"}}"#)
                    .await
                    .status,
                400
            );
            let gallery = "/api/assets?sets=collapse";
            let initial = send(addr, "GET", gallery, "", "").await.json();
            assert_eq!(initial["items"][0]["path"], "c-concept.png");
            let patch = json!({"roles":{"b.png":"wireframe"},"cover":"b.png"}).to_string();
            let changed = send(addr, "PATCH", &u, "", &patch).await.json();
            assert_eq!(changed["item"]["cover_path"], "b.png");
            assert_eq!(changed["item"]["items"][1]["role"], "wireframe");
            let explicit = send(
                addr,
                "GET",
                &format!("/api/assets?sets=collapse&kind=model&set_at={id}"),
                "",
                "",
            ).await.json();
            assert_eq!(explicit["position"], 0);
            assert_eq!(explicit["items"][0]["path"], "a.glb");
            assert_eq!(explicit["items"][0]["set"]["matching_members"], json!(["a.glb"]));
            let unfiltered = send(addr, "GET", gallery, "", "").await.json();
            assert_eq!(unfiltered["items"][0]["path"], "b.png");
            assert!(unfiltered["items"][0]["set"].get("matching_size").is_none());
            assert!(unfiltered["items"][0]["set"].get("matching_members").is_none());
            assert_eq!(
                send(addr, "PATCH", &u, "", &patch).await.json()["revision"],
                changed["revision"]
            );
            let d = send(addr, "PATCH", &u, "", r#"{"remove":["a.glb","b.png"]}"#)
                .await
                .json();
            assert_eq!(d["item"], Value::Null);
            assert_eq!(send(addr, "GET", &u, "", "").await.status, 404);
            let again = send(addr, "POST", "/api/sets", "", post).await.json();
            let u = format!("/api/set?id={}", again["item"]["id"].as_str().unwrap());
            assert_eq!(send(addr, "DELETE", &u, "", "").await.status, 200);
            assert_eq!(
                send(addr, "GET", "/api/sets", "", "").await.json()["items"],
                json!([])
            );
            server.abort();
            let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = l.local_addr().unwrap();
            let app =
                repograph_server::router(repo.path().into(), None, Some(&cat), addr.port(), true, None)
                    .unwrap();
            let server = tokio::spawn(repograph_server::listen(l, app));
            for (method, url) in [
                ("POST", "/api/sets"),
                ("POST", "/api/sets/stack"),
                ("PATCH", &u),
                ("DELETE", &u),
                ("POST", &confirm),
            ] {
                assert_eq!(send(addr, method, url, "", "{}").await.status, 403);
            }
            server.abort();
        });
    assert!(!repo.path().join(".repograph").exists());
}

#[test]
fn similar_returns_only_free_non_noise_files_with_their_closest_member() {
    let repo = tempfile::tempdir().unwrap();
    let ext = tempfile::tempdir().unwrap();
    let cat = ext.path().join("catalog.json");
    let root = repo.path();
    fs::create_dir(root.join("build")).unwrap();
    let pic = image::RgbImage::from_fn(48, 48, |x, y| {
        if (x + 2 * y) % 17 < 8 {
            image::Rgb([190, 110, 12])
        } else {
            image::Rgb([30, 20, 2])
        }
    });
    for p in ["member.png", "second.png", "a.png", "b.png", "other.png", "build/noise.png"] {
        pic.save(root.join(p)).unwrap();
    }
    fs::write(root.join("part.glb"), "no cached preview").unwrap();
    tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = l.local_addr().unwrap();
        let app = repograph_server::router(root.into(), None, Some(&cat), addr.port(), false, None).unwrap();
        let server = tokio::spawn(repograph_server::listen(l, app));
        let set = send(addr, "POST", "/api/sets", "", r#"{"title":"Subject","paths":["member.png","second.png"]}"#).await.json();
        let url = format!("/api/set/similar?id={}", set["item"]["id"].as_str().unwrap());
        let ready = tokio::time::timeout(std::time::Duration::from_secs(5), async {
            loop {
                let v = send(addr, "GET", &url, "", "").await.json();
                if v["ready"] == true { break v; }
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
        }).await.unwrap();
        let paths = |v: &Value| v["items"].as_array().unwrap().iter()
            .map(|i| i["path"].as_str().unwrap().to_owned()).collect::<Vec<_>>();
        assert_eq!(paths(&ready), ["a.png", "b.png", "other.png"]);
        for hit in ready["items"].as_array().unwrap() {
            assert_eq!(hit["distance"], 0);
            assert_eq!(hit["match"], "member.png");
            assert_eq!(hit["kind"], "image");
            assert!(hit["set"].is_null());
        }
        let other = send(addr, "POST", "/api/sets", "", r#"{"title":"Other","paths":["a.png","part.glb"]}"#).await;
        assert_eq!(other.status, 201);
        let limited = send(addr, "GET", &format!("{url}&limit=1"), "", "").await.json();
        assert_eq!(paths(&limited), ["b.png"]);
        server.abort();
    });
}

#[test]
fn folder_preview_distinguishes_subject_and_collection_folders_and_supports_create_then_undo() {
    let repo = tempfile::tempdir().unwrap();
    let ext = tempfile::tempdir().unwrap();
    let cat = ext.path().join("catalog.json");
    let root = repo.path();
    fs::write(root.join("repograph.toml"), "use=['visual-assets']").unwrap();
    fs::create_dir_all(root.join("UserSpace/pic/char/White_OWL")).unwrap();
    fs::create_dir_all(root.join("docs/art/portraits")).unwrap();
    for p in [
        "UserSpace/pic/char/White_OWL/Layer 0.png",
        "UserSpace/pic/char/White_OWL/Layer 0 2.png",
        "UserSpace/pic/char/White_OWL/Layer 0 3.png",
        "UserSpace/pic/char/White_OWL/Pasted Image.png",
        "UserSpace/pic/char/White_OWL/tool-2026-11-28-4069-turnaround.png",
        "docs/art/portraits/portrait-alpha.png",
        "docs/art/portraits/portrait-beta.png",
    ] {
        fs::write(root.join(p), p).unwrap();
    }
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = l.local_addr().unwrap();
            let app = repograph_server::router(
                root.into(),
                None,
                Some(&cat),
                addr.port(),
                false,
                None,
            )
            .unwrap();
            let server = tokio::spawn(repograph_server::listen(l, app));

            let collapsed = send(addr, "GET", "/api/assets?sets=collapse&q=White_OWL", "", "").await.json();
            assert_eq!(collapsed["total"], 1);
            let stack = &collapsed["items"][0]["set"];
            assert_eq!(stack["title"], "White_OWL");
            assert_eq!(stack["size"], 5);
            assert_eq!(stack["state"], "proposed");
            let id = stack["id"].as_str().unwrap();
            let url = format!("/api/set?id={id}");
            let proposal = send(addr, "GET", &url, "", "").await.json();
            assert_eq!(proposal["by"], "rule:subject-folder");
            assert_eq!(proposal["confidence"], Value::Null);
            assert_eq!(send(addr, "POST", "/api/undo", "", "").await.status, 409);
            let confirmed = send(addr, "POST", &format!("/api/set/confirm?id={id}"), "", "{}").await.json();
            assert_eq!(confirmed["item"]["state"], "confirmed");
            assert_eq!(send(addr, "POST", "/api/undo", "", "").await.json()["revision"], proposal["revision"]);
            assert_eq!(send(addr, "GET", &url, "", "").await.json()["state"], "proposed");
            assert_eq!(send(addr, "DELETE", &url, "", "").await.status, 200);
            assert_eq!(send(addr, "POST", "/api/undo", "", "").await.json()["revision"], proposal["revision"]);
            assert_eq!(send(addr, "DELETE", &url, "", "").await.status, 200);

            let owl = send(
                addr,
                "GET",
                "/api/sets/folder?path=UserSpace/pic/char/White_OWL/Pasted%20Image.png",
                "",
                "",
            )
            .await;
            assert_eq!(owl.status, 200);
            let owl_json = owl.json();
            let owl_rev = owl_json["revision"].as_str().unwrap().to_owned();
            assert!(!owl_rev.is_empty());
            assert_eq!(owl_json["folder"], "UserSpace/pic/char/White_OWL");
            assert_eq!(owl_json["suggested_title"], "White_OWL");
            assert_eq!(owl_json["subject_folder"], true);
            assert_eq!(owl_json["items"].as_array().unwrap().len(), 5);

            let portraits = send(
                addr,
                "GET",
                "/api/sets/folder?path=docs/art/portraits/portrait-alpha.png",
                "",
                "",
            )
            .await
            .json();
            assert_eq!(portraits["subject_folder"], false);
            assert_eq!(portraits["items"].as_array().unwrap().len(), 2);

            let created = send(
                addr,
                "POST",
                "/api/sets",
                &format!("If-Match: {owl_rev}\r\n"),
                &json!({
                    "title": "White_OWL",
                    "paths": [
                        "UserSpace/pic/char/White_OWL/Layer 0.png",
                        "UserSpace/pic/char/White_OWL/Layer 0 2.png",
                        "UserSpace/pic/char/White_OWL/Layer 0 3.png"
                    ]
                })
                .to_string(),
            )
            .await;
            assert_eq!(created.status, 201);
            let id = created.json()["item"]["id"].as_str().unwrap().to_owned();

            let stale = send(
                addr,
                "POST",
                "/api/sets",
                &format!("If-Match: {owl_rev}\r\n"),
                &json!({
                    "title": "Stale Preview",
                    "paths": [
                        "UserSpace/pic/char/White_OWL/Layer 0.png",
                        "UserSpace/pic/char/White_OWL/Pasted Image.png"
                    ]
                })
                .to_string(),
            )
            .await;
            assert_eq!(stale.status, 409);
            let bad_folder = send(addr, "GET", "/api/sets/folder?path=../escape.png", "", "").await;
            assert_eq!(bad_folder.status, 400);

            let sim = send(addr, "GET", &format!("/api/set/similar?id={id}"), "", "")
                .await
                .json();
            assert!(sim["revision"].as_str().is_some_and(|r| !r.is_empty()));
            let sim_items = sim["items"].as_array().unwrap();
            assert_eq!(sim_items.len(), 2);
            assert!(sim_items.iter().all(|it| it["source"] == "same_folder" && it["distance"].is_null()));

            let undone = send(addr, "POST", "/api/undo", "", "").await;
            assert_eq!(undone.status, 200);
            assert_eq!(
                send(addr, "GET", &format!("/api/set?id={id}"), "", "")
                    .await
                    .status,
                404
            );
            let owl_after_undo = send(
                addr,
                "GET",
                "/api/sets/folder?path=UserSpace/pic/char/White_OWL/Pasted%20Image.png",
                "",
                "",
            )
            .await
            .json();
            assert_eq!(owl_after_undo["items"].as_array().unwrap().len(), 5);
            server.abort();
        });
}

async fn serve_sets(root: &std::path::Path, cat: &std::path::Path, read_only: bool)
    -> (std::net::SocketAddr, tokio::task::JoinHandle<()>)
{
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    let router = repograph_server::router(root.into(), None, Some(cat), addr.port(), read_only, None).unwrap();
    (addr, tokio::spawn(async move { repograph_server::listen(l, router).await.unwrap() }))
}

async fn rescan(addr: std::net::SocketAddr) {
    use std::time::Duration;
    let version = send(addr, "GET", "/api/meta", "", "").await.json()["scan"]["version"].as_u64().unwrap();
    assert!(send(addr, "POST", "/api/rescan", "", "").await.status < 300);
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let meta = send(addr, "GET", "/api/meta", "", "").await.json();
            if meta["scan"]["version"].as_u64().unwrap() > version { break; }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }).await.unwrap();
}

#[tokio::test]
async fn dissolving_a_moved_folder_keeps_ten_cards_in_the_same_subcategory_and_undo_restores_the_set() {
    let repo = tempfile::tempdir().unwrap();
    let ext = tempfile::tempdir().unwrap();
    let cat = ext.path().join("catalog.json");
    let root = repo.path();
    fs::write(root.join("repograph.toml"), "use=['visual-assets']\n[taxonomy]\n\
        assets=[{id='art',label='Art'},{id='art/device',label='Device'},{id='misc',label='Other'}]\n\
        rules=[{scope='assets',glob='Compass/**',category='misc'}]\n").unwrap();
    fs::create_dir(root.join("Compass")).unwrap();
    let paths: Vec<_> = (0..10).map(|n| format!("Compass/Layer {n}.png")).collect();
    for path in &paths {
        fs::write(root.join(path), path).unwrap();
    }
    let (addr, server) = serve_sets(root, &cat, false).await;
    let initial = send(addr, "GET", "/api/sets", "", "").await.json();
    let proposal = &initial["items"][0];
    assert_eq!(proposal["state"], "proposed");
    assert_eq!(proposal["category"], "misc");
    let id = proposal["id"].as_str().unwrap();
    let url = format!("/api/set?id={id}");
    let body = json!({"sets":[id], "paths":[], "category":"art/device"});
    let moved = send(addr, "POST", "/api/assets/move", "", &body.to_string()).await.json();
    let match_moved = format!("If-Match: {}\r\n", moved["revision"].as_str().unwrap());
    let grouped = fs::read(&cat).unwrap();
    let gallery = "/api/assets?category=art%2Fdevice&descendants=0&kind=image&sets=collapse&sort=path";
    let before = send(addr, "GET", gallery, "", "").await.json();
    assert_eq!(before["total"], 1);
    assert_eq!(before["items"][0]["set"]["matching_size"], 10);
    assert_eq!(before["items"][0]["category_source"], "set");

    let check_cards = |page: Value| {
        assert_eq!(page["total"], 10);
        let cards = page["items"].as_array().unwrap();
        assert_eq!(cards.len(), paths.len());
        for (card, path) in cards.iter().zip(&paths) {
            assert_eq!(card["path"], path.as_str());
            assert!(card["set"].is_null());
            assert_eq!(card["category"], "art/device");
            assert_eq!(card["category_source"], "human");
            assert_eq!(fs::read_to_string(root.join(path)).unwrap(), *path);
        }
    };
    let removed = send(addr, "DELETE", &url, &match_moved, "").await.json();
    check_cards(send(addr, "GET", gallery, "", "").await.json());
    rescan(addr).await;
    check_cards(send(addr, "GET", gallery, "", "").await.json());
    let token = format!("If-Match: {}\r\n", removed["revision"].as_str().unwrap());
    let undo = send(addr, "POST", "/api/undo", &token, "").await.json();
    assert_eq!(undo["files"], false);
    assert_eq!(undo["revision"], moved["revision"]);
    assert_eq!(fs::read(&cat).unwrap(), grouped);
    let restored = send(addr, "GET", gallery, "", "").await.json();
    assert_eq!(restored["total"], 1);
    assert_eq!(restored["items"][0]["set"], before["items"][0]["set"]);

    let remove = json!({"remove":&paths[..2]});
    let partial = send(addr, "PATCH", &url, &match_moved, &remove.to_string()).await.json();
    assert_eq!(partial["item"]["members"].as_array().unwrap().len(), 8);
    rescan(addr).await;
    let split = send(addr, "GET", gallery, "", "").await.json();
    assert_eq!(split["total"], 3);
    assert_eq!(split["items"][0]["set"]["size"], 8);
    assert!(split["items"].as_array().unwrap()[1..].iter().all(|item| item["set"].is_null()));
    assert_eq!(send(addr, "DELETE", &url, "", "").await.status, 200);
    server.abort();
    let (addr, server) = serve_sets(root, &cat, false).await;
    check_cards(send(addr, "GET", gallery, "", "").await.json());
    server.abort();
}

#[tokio::test]
async fn folder_proposals_respect_dissolution_on_rescan_restart_and_content_edits() {
    let repo = tempfile::tempdir().unwrap();
    let ext = tempfile::tempdir().unwrap();
    let cat = ext.path().join("catalog.json");
    fs::write(repo.path().join("repograph.toml"), "use=['visual-assets']").unwrap();
    let dir = repo.path().join("Arch");
    fs::create_dir(&dir).unwrap();
    fs::write(dir.join("Layer 0.png"), "front").unwrap();
    fs::write(dir.join("Pasted Image.png"), "side").unwrap();
    let (addr, server) = serve_sets(repo.path(), &cat, true).await;
    assert_eq!(send(addr, "GET", "/api/sets", "", "").await.json()["items"], json!([]));
    assert!(!cat.exists());
    server.abort();

    let (addr, server) = serve_sets(repo.path(), &cat, false).await;
    let initial = send(addr, "GET", "/api/sets", "", "").await.json();
    let id = initial["items"][0]["id"].as_str().unwrap();
    let url = format!("/api/set?id={id}");
    let removed = send(addr, "PATCH", &url, "", r#"{"remove":["Arch/Layer 0.png"]}"#).await.json();
    assert_eq!(removed["item"], Value::Null);
    assert_eq!(send(addr, "POST", "/api/undo", "", "").await.json()["revision"], initial["revision"]);
    let rejected = send(addr, "DELETE", &url, "", "").await.json();
    assert_eq!(removed["revision"], rejected["revision"], "both ways of dissolving remember the reviewed membership");
    let dismissed = fs::read(&cat).unwrap();
    let catalog: Value = serde_json::from_slice(&dismissed).unwrap();
    assert_eq!(catalog["version"], 3);
    assert_eq!(catalog["dismissed_folder_sets"].as_array().unwrap().len(), 1);

    fs::write(dir.join("Layer 0.png"), "a later rendering").unwrap();
    rescan(addr).await;
    assert_eq!(send(addr, "GET", "/api/sets", "", "").await.json()["items"], json!([]));
    assert_eq!(fs::read(&cat).unwrap(), dismissed);
    server.abort();

    let (addr, server) = serve_sets(repo.path(), &cat, false).await;
    assert_eq!(send(addr, "GET", "/api/sets", "", "").await.json()["items"], json!([]));
    assert_eq!(fs::read(&cat).unwrap(), dismissed);
    server.abort();
    fs::write(dir.join("Layer 3.png"), "rear").unwrap();
    let (addr, server) = serve_sets(repo.path(), &cat, false).await;
    let next = send(addr, "GET", "/api/sets", "", "").await.json();
    assert_eq!(next["items"].as_array().unwrap().len(), 1);
    assert_eq!(next["items"][0]["size"], 3);
    assert_eq!(next["items"][0]["state"], "proposed");
    server.abort();
}

#[tokio::test]
async fn folder_proposals_follow_external_ownership_without_a_browser_or_repository_rescan() {
    use std::time::Duration;
    let repo = tempfile::tempdir().unwrap();
    let ext = tempfile::tempdir().unwrap();
    let cat = ext.path().join("catalog.json");
    for path in ["Arch/Layer 0.png", "Arch/Layer 1.png", "Arch/Layer 2.png", "Arch/Layer 3.png",
        "Gate/Layer 0.png", "Gate/Pasted Image.png", "icons/copper and steel.png",
        "portraits/ash and gold.png", "armor/armor-cloak.png", "armor/armor-blade.png",
        "armor/cursor-iron.png", "green-slices/01.png", "green-slices/02.png", "locked.png", "pending.png"] {
        let p = repo.path().join(path);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(&p, path).unwrap();
    }
    fs::write(repo.path().join("repograph.toml"),
        "use=['visual-assets']\n[taxonomy]\nassets=[{id='metal',label='Metal'}]\nrules=[{scope='assets',glob='Arch/**',category='metal'},{scope='assets',glob='Gate/Layer*',category='metal'}]\n").unwrap();
    let held = |id: &str, state: &str, paths: [&str; 2]| json!({
        "id":id,"state":state,"title":"Existing","category":null,"note":"","reason":"","confidence":null,
        "by":"curator","created_at":"now","updated_at":"now","members":paths,"roles":{},"cover":null
    });
    fs::write(&cat, json!({"version":3,"planned":[],"docs":{},"assets":{},"sets":{
        "set-00000001":held("set-00000001","confirmed",["Arch/Layer 0.png","locked.png"]),
        "set-00000002":held("set-00000002","proposed",["Arch/Layer 1.png","pending.png"])
    }}).to_string()).unwrap();
    let (addr, server) = serve_sets(repo.path(), &cat, false).await;
    let sets = send(addr, "GET", "/api/sets", "", "").await.json();
    let items = sets["items"].as_array().unwrap();
    assert_eq!(items.len(), 4, "only unnamed/default-file subject folders get automatic proposals");
    assert!(!items.iter().any(|s| matches!(s["title"].as_str(), Some("armor" | "green-slices"))));
    let arch = items.iter().find(|s| s["title"] == "Arch").unwrap();
    assert_eq!(arch["category"], "metal");
    assert_eq!(items.iter().find(|s| s["title"] == "Gate").unwrap()["category"], Value::Null);
    let url = format!("/api/set?id={}", arch["id"].as_str().unwrap());
    assert_eq!(send(addr, "GET", &url, "", "").await.json()["members"], json!(["Arch/Layer 2.png","Arch/Layer 3.png"]));
    let initial_scan = send(addr, "GET", "/api/meta", "", "").await.json()["scan"]["version"].clone();

    let mut disk: Value = serde_json::from_slice(&fs::read(&cat).unwrap()).unwrap();
    assert!(disk.get("dismissed_folder_sets").is_none());
    disk["sets"].as_object_mut().unwrap().retain(|_, s| s["by"] != "curator");
    let temp = cat.with_extension("tmp");
    fs::write(&temp, disk.to_string()).unwrap();
    fs::rename(temp, &cat).unwrap();
    tokio::time::timeout(Duration::from_secs(6), async {
        loop {
            let disk: Value = serde_json::from_slice(&fs::read(&cat).unwrap()).unwrap();
            if disk["sets"].as_object().unwrap().values().any(|s|
                s["by"] == "rule:subject-folder" && s["members"] == json!(["Arch/Layer 0.png","Arch/Layer 1.png"])) { break; }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }).await.unwrap();
    assert_eq!(send(addr, "GET", "/api/meta", "", "").await.json()["scan"]["version"], initial_scan);
    assert_eq!(send(addr, "POST", "/api/undo", "", "").await.status, 409);
    server.abort();
}

#[tokio::test]
async fn stacking_gallery_cards_preserves_the_winner_and_undo_restores_both_sides() {
    let repo = tempfile::tempdir().unwrap();
    let ext = tempfile::tempdir().unwrap();
    let catalog = ext.path().join("catalog.json");
    let large = "set-00000001";
    let small = "set-00000002";
    let peer = "set-00000003";
    let a = "loose.png";
    let b = "detail.final.png";
    for path in [a, b, "rear.png", "front.png", "side.png", "top.png", "left.png", "right.png"] {
        fs::write(repo.path().join(path), path).unwrap();
    }
    fs::write(repo.path().join("repograph.toml"),
        "[taxonomy]\nassets=[{id='detail',label='Detail'}]\nrules=[{scope='assets',glob='detail.final.png',category='detail'}]\n").unwrap();
    let seed = |id: &str, title: &str, state: &str, members: &[&str]| json!({
        "id":id, "title":title, "state":state, "category":null, "by":"curator", "note":"kept",
        "reason":"judged", "confidence":0.8, "created_at":"then", "updated_at":"then",
        "members":members, "cover":members[1], "roles":{(members[0]):"concept"}
    });
    fs::write(&catalog, json!({"version":3,"planned":[],"assets":{},"docs":{},"sets":{
        (large):seed(large, "Large", "proposed", &["rear.png","front.png","missing.png"]),
        (small):seed(small, "Small", "confirmed", &["side.png","top.png"]),
        (peer):seed(peer, "Peer", "proposed", &["right.png","left.png"])
    }}).to_string()).unwrap();
    let (addr, server) = serve_sets(repo.path(), &catalog, false).await;
    let baseline = send(addr, "GET", "/api/sets", "", "").await.json();
    let revision = baseline["revision"].as_str().unwrap();
    let before = fs::read(&catalog).unwrap();
    let token = format!("If-Match: {revision}\r\n");
    let file = |path: &str| json!({"path":path});
    let set = |id: &str| json!({"set":id});
    let merged = json!(["rear.png","front.png","missing.png","side.png","top.png"]);
    for (source, target, winner, title, state, members, donor) in [
        (file(a), file(b), None, "detail.final", "confirmed", json!([b,a]), None),
        (file(a), set(large), Some(large), "Large", "proposed", json!(["rear.png","front.png","missing.png",a]), None),
        (set(small), file(b), Some(small), "Small", "confirmed", json!(["side.png","top.png",b]), None),
        (set(small), set(large), Some(large), "Large", "proposed", merged.clone(), Some(small)),
        (set(large), set(small), Some(large), "Large", "proposed", merged, Some(small)),
        (set(small), set(peer), Some(peer), "Peer", "proposed", json!(["right.png","left.png","side.png","top.png"]), Some(small)),
        (set(peer), set(small), Some(small), "Small", "confirmed", json!(["side.png","top.png","right.png","left.png"]), Some(peer)),
    ] {
        let body = json!({"source": source, "target": target}).to_string();
        let response = send(addr, "POST", "/api/sets/stack", &token, &body).await;
        assert_eq!(response.status, 200, "{body}: {}", String::from_utf8_lossy(&response.body));
        let receipt = response.json();
        let id = receipt["item"]["id"].as_str().unwrap();
        assert_eq!(receipt["item"], json!({"id":id, "title":title, "size":members.as_array().unwrap().len()}));
        assert_ne!(receipt["revision"], revision);
        let got = send(addr, "GET", &format!("/api/set?id={id}"), "", "").await.json();
        assert_eq!(got["members"], members);
        assert_eq!(got["state"], state);
        if let Some(winner) = winner {
            assert_eq!(id, winner);
            assert_eq!(got["by"], "curator");
            assert_eq!(got["note"], "kept");
            assert_eq!(got["cover"], members[1]);
            assert_eq!(got["roles"][members[0].as_str().unwrap()], "concept");
        } else {
            assert_eq!(got["by"], "human");
            assert_eq!(got["category"], "detail");
        }
        if let Some(donor) = donor {
            assert_eq!(send(addr, "GET", &format!("/api/set?id={donor}"), "", "").await.status, 404);
            assert_eq!(got["roles"][if donor == small { "side.png" } else { "right.png" }], "concept");
        }
        if winner == Some(large) { assert_eq!(got["missing"], json!(["missing.png"])); }
        assert_eq!(send(addr, "POST", "/api/sets/stack", &token, &body).await.status, 409);
        assert_eq!(send(addr, "POST", "/api/undo", "", "").await.json()["revision"], revision);
        assert_eq!(fs::read(&catalog).unwrap(), before, "one undo restores the exact previous bytes");
        assert_eq!(send(addr, "POST", "/api/undo", "", "").await.status, 409);
    }
    for (source, target) in [(file(a), file(a)), (set(large), set(large)), (set(small), file("side.png"))] {
        let body = json!({"source":source,"target":target}).to_string();
        assert_eq!(send(addr, "POST", "/api/sets/stack", &token, &body).await.status, 400);
    }
    assert_eq!(fs::read(&catalog).unwrap(), before);
    server.abort();
}

#[tokio::test]
async fn singleton_creation_and_batch_transfers_are_individually_undoable() {
    let repo = tempfile::tempdir().unwrap();
    let ext = tempfile::tempdir().unwrap();
    let catalog = ext.path().join("catalog.json");
    for path in ["a.png", "b.png", "c.png", "d.png", "e.png"] {
        fs::write(repo.path().join(path), path).unwrap();
    }
    let (addr, server) = serve_sets(repo.path(), &catalog, false).await;
    let empty = send(addr, "POST", "/api/sets", "", r#"{"title":"Empty","paths":[]}"#).await;
    assert_eq!(empty.status, 400);
    let single = send(addr, "POST", "/api/sets", "", r#"{"title":"Solo","paths":["a.png"]}"#).await;
    assert_eq!(single.status, 201);
    let single = single.json();
    let url = |item: &Value| format!("/api/set?id={}", item["item"]["id"].as_str().unwrap());
    let solo = url(&single);
    let renamed = send(addr, "PATCH", &solo, "", r#"{"title":"Renamed"}"#).await.json();
    assert_eq!(renamed["item"]["title"], "Renamed");
    assert_eq!(renamed["item"]["members"], json!(["a.png"]));

    let group = send(addr, "POST", "/api/sets", "", r#"{"title":"Pair","paths":["b.png","c.png"]}"#).await.json();
    let pair = url(&group);
    assert_eq!(send(addr, "GET", &solo, "", "").await.json()["members"], json!(["a.png"]));
    let token = format!("If-Match: {}\r\n", group["revision"].as_str().unwrap());
    let before = fs::read(&catalog).unwrap();

    let moved = send(addr, "POST", "/api/sets", &token, r#"{"title":"Moved","paths":["b.png"]}"#).await.json();
    assert_eq!(moved["item"]["members"], json!(["b.png"]));
    assert_eq!(send(addr, "GET", &pair, "", "").await.status, 404);
    assert_eq!(send(addr, "GET", &solo, "", "").await.json()["members"], json!(["a.png"]));
    assert_eq!(send(addr, "POST", "/api/undo", "", "").await.json()["revision"], group["revision"]);
    assert_eq!(fs::read(&catalog).unwrap(), before);

    let joined = send(addr, "PATCH", &solo, &token, r#"{"add":["b.png","d.png"]}"#).await.json();
    assert_eq!(joined["item"]["members"], json!(["a.png","b.png","d.png"]));
    assert_eq!(send(addr, "GET", &pair, "", "").await.status, 404);
    assert_eq!(send(addr, "POST", "/api/undo", "", "").await.json()["revision"], group["revision"]);
    assert_eq!(fs::read(&catalog).unwrap(), before);

    let batch = send(addr, "POST", "/api/sets", &token, r#"{"title":"Batch","paths":["e.png","a.png","d.png"]}"#).await.json();
    assert_eq!(batch["item"]["members"], json!(["e.png","a.png","d.png"]));
    assert_eq!(send(addr, "GET", &solo, "", "").await.status, 404);
    assert_eq!(send(addr, "POST", "/api/undo", "", "").await.json()["revision"], group["revision"]);
    assert_eq!(fs::read(&catalog).unwrap(), before);

    let removed = send(addr, "PATCH", &solo, &token, r#"{"remove":["a.png"]}"#).await.json();
    assert_eq!(removed["item"], Value::Null);
    assert_eq!(send(addr, "GET", &solo, "", "").await.status, 404);
    server.abort();
}
