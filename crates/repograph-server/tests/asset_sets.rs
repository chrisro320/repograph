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
                repograph_server::router(repo.path().into(), None, Some(&cat), addr.port(), false)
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
                repograph_server::router(repo.path().into(), None, Some(&cat), addr.port(), true)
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
