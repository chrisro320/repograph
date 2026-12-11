mod common;
use common::send;
use serde_json::{Value, json};
use std::{fs, net::SocketAddr, path::Path};
fn fixture(root: &Path) {
    fs::write(root.join("repograph.toml"),"use=['public-credits']\n[zones.lab]\npaths=['lab']\nrole='experiment'\n[zones.official]\npaths=['official']\nrole='production'\n[zones.guide]\npaths=['guide']\nrole='canonical'\n[zones.src]\npaths=['src']\nrole='code'\n").unwrap();
    fs::create_dir_all(root.join("packs")).unwrap();
    fs::write(root.join("packs/public-credits.toml"), "[pack]\nname='public-credits'\nlabel='Public credits'\ndescription='Protect credited artwork.'\ndetect=[]\n[[review.fields]]\nid='published_credit'\nlabel='Published credit'\ntype='bool'\nprotects=true").unwrap();
    for p in [
        "lab/used.png",
        "lab/approved.png",
        "lab/credited.png",
        "official/tile.png",
        "guide/tile.png",
        "src/tile.png",
        "lab/safe.png",
    ] {
        let x = root.join(p);
        fs::create_dir_all(x.parent().unwrap()).unwrap();
        fs::write(x, p).unwrap();
    }
    fs::write(root.join("README.md"), "![used](lab/used.png)").unwrap();
}
async fn json_req(addr: SocketAddr, verb: &str, url: &str, v: Value) -> (u16, Value) {
    let r = send(addr, verb, url, "", &v.to_string()).await;
    (r.status, r.json())
}
async fn app(root: &Path, ro: bool) -> (SocketAddr, tokio::task::JoinHandle<std::io::Result<()>>) {
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    let router = repograph_server::router(root.into(), None, None, addr.port(), ro, None).unwrap();
    (addr, tokio::spawn(repograph_server::listen(l, router)))
}
#[test]
fn each_protection_reason_returns_422_and_bulk_rejects_per_path() {
    let d = tempfile::tempdir().unwrap();
    fixture(d.path());
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(protected_flow(d.path()));
}
async fn protected_flow(root: &Path) {
    let (addr, server) = app(root, false).await;
    let by_path = "/api/catalog/asset?path=";
    let (s, _) = json_req(
        addr,
        "PATCH",
        &format!("{by_path}lab/approved.png"),
        json!({"status":"approved"}),
    )
    .await;
    assert_eq!(s, 200);
    let (s, _) = json_req(
        addr,
        "PATCH",
        &format!("{by_path}lab/credited.png"),
        json!({"fields":{"published_credit":true}}),
    )
    .await;
    assert_eq!(s, 200);
    let pairs = [
        ("lab/used.png", "used"),
        ("lab/approved.png", "approved"),
        ("lab/credited.png", "field:published_credit"),
        ("official/tile.png", "protected_zone"),
        ("guide/tile.png", "protected_zone"),
        ("src/tile.png", "protected_zone"),
    ];
    for (path, reason) in pairs {
        let detail = send(addr, "GET", &format!("/api/asset?path={path}"), "", "")
            .await
            .json();
        assert_eq!(detail["protect"], json!([reason]));
        let (s, v) = json_req(
            addr,
            "PATCH",
            &format!("{by_path}{path}"),
            json!({"cleanup":"to_clean"}),
        )
        .await;
        assert_eq!(s, 422);
        assert_eq!(v["error"]["code"], "protected");
        assert!(v["error"]["message"].as_str().unwrap().contains(reason));
    }
    let paths: Vec<_> = pairs
        .iter()
        .map(|(p, _)| *p)
        .chain(["lab/safe.png"])
        .collect();
    let (s, b) = json_req(
        addr,
        "PATCH",
        "/api/catalog/assets",
        json!({"paths":paths,"patch":{"cleanup":"to_clean"}}),
    )
    .await;
    assert_eq!(s, 200);
    assert_eq!(b["item"]["updated"], json!(["lab/safe.png"]));
    let rejected = b["item"]["rejected"].as_array().unwrap();
    assert_eq!(rejected.len(), pairs.len());
    for ((path, reason), r) in pairs.iter().zip(rejected) {
        assert_eq!(r["path"], *path);
        assert_eq!(r["reasons"], json!([reason]));
    }
    let (s, _) = json_req(
        addr,
        "PATCH",
        "/api/catalog/assets",
        json!({"paths":["lab/safe.png","absent.png"],"patch":{"review_note":"not committed"}}),
    )
    .await;
    assert_eq!(s, 404);
    let detail = send(addr, "GET", "/api/asset?path=lab/safe.png", "", "")
        .await
        .json();
    assert_eq!(detail["meta"]["review_note"], "");
    let plan = send(addr, "GET", "/api/cleanup/plan", "", "").await.json();
    assert_eq!(plan["protected"], 0);
    let row = &plan["items"][0];
    let input = json!({"reason":"fixture acceptance","items":[{"path":row["path"],"sha256":row["sha256"]}]});
    let (s, v) = json_req(addr, "POST", "/api/cleanup/apply", input).await;
    assert_eq!(s, 200, "{v}");
    let id = &v["batch"]["id"];
    assert!(id.is_string());
    assert!(!root.join("lab/safe.png").exists());
    assert_eq!(
        send(addr, "GET", "/api/asset?path=lab/safe.png", "", "")
            .await
            .status,
        404
    );
    let trash = send(addr, "GET", "/api/trash", "", "").await.json();
    assert_eq!(trash["batches"][0]["id"], *id);
    let (s, res) = json_req(addr, "POST", "/api/trash/restore", json!({"batch_id":id})).await;
    assert_eq!(s, 200);
    assert_eq!(res["restored"], json!(["lab/safe.png"]));
    assert_eq!(
        send(addr, "GET", "/api/asset?path=lab/safe.png", "", "")
            .await
            .json()["cleanup"],
        "to_clean"
    );
    assert_eq!(
        json_req(
            addr,
            "POST",
            "/api/trash/purge",
            json!({"batch_id":id,"confirm":"wrong"})
        )
        .await
        .0,
        400
    );
    let (s, res) = json_req(
        addr,
        "POST",
        "/api/trash/purge",
        json!({"batch_id":id,"confirm":id}),
    )
    .await;
    assert_eq!(s, 200);
    assert_eq!(res["purged"], *id);
    assert!(
        fs::read_to_string(root.join(".repograph/cleanup-log.jsonl"))
            .unwrap()
            .lines()
            .count()
            == 3
    );
    server.abort();
}
#[test]
fn read_only_blocks_all_cleanup_writes_but_plan_and_trash_are_readable() {
    let d = tempfile::tempdir().unwrap();
    fixture(d.path());
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(readonly_flow(d.path()));
}
async fn readonly_flow(root: &Path) {
    let (addr, server) = app(root, true).await;
    for (m, url) in [
        ("PATCH", "/api/catalog/asset?path=lab/safe.png"),
        ("PATCH", "/api/catalog/assets"),
        ("POST", "/api/cleanup/apply"),
        ("POST", "/api/trash/restore"),
        ("POST", "/api/trash/purge"),
    ] {
        let (s, v) = json_req(addr, m, url, json!({})).await;
        assert_eq!(s, 403);
        assert_eq!(v["error"]["code"], "read_only");
    }
    for url in ["/api/cleanup/plan", "/api/trash"] {
        assert_eq!(send(addr, "GET", url, "", "").await.status, 200);
    }
    assert!(!root.join(".repograph").exists());
    server.abort();
}
