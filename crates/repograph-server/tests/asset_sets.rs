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
        "[[taxonomy.assets]]\nid='art'\nlabel='Art'\n",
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
                r#"{"title":"Device","category":"art","paths":["a.glb","b.png","c-concept.png"]}"#;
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
            assert_eq!(collapsed["items"][0]["path"], "c-concept.png");
            assert_eq!(
                send(addr, "GET", "/api/assets?category=art", "", "")
                    .await
                    .json()["total"],
                3
            );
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
            let patch = json!({"roles":{"b.png":"wireframe"},"cover":"b.png"}).to_string();
            let changed = send(addr, "PATCH", &u, "", &patch).await.json();
            assert_eq!(changed["item"]["cover_path"], "b.png");
            assert_eq!(changed["item"]["items"][1]["role"], "wireframe");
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

            // Reusing the stale preview revision must fail with 409 instead of stealing grouped members.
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

            // One-step undo removes the created set and restores all 5 files as ungrouped.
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
