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
                repograph_server::router(r.into(), None, Some(&path), addr.port(), false).unwrap();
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
                repograph_server::router(r.into(), None, Some(&path), a.port(), true).unwrap();
            let srv = tokio::spawn(repograph_server::listen(l, router));
            for (m, u) in [
                ("PATCH", u),
                ("POST", "/api/suggestions/accept"),
                ("POST", "/api/suggestions/dismiss"),
            ] {
                assert_eq!(send(a, m, u, "", "{}").await.status, 403);
            }
            srv.abort();
        });
    assert_eq!(fs::read_to_string(r.join("docs/a.md")).unwrap(), "# A\n");
    assert!(!r.join(".repograph").exists());
}
