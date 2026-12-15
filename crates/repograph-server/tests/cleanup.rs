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
    assert!(send(addr, "GET", "/api/trash", "", "").await.json()["batches"].as_array().unwrap().is_empty());
    assert_eq!(
        json_req(addr, "POST", "/api/trash/purge", json!({"batch_id":id,"confirm":id}))
            .await
            .0,
        404
    );
    assert!(
        fs::read_to_string(root.join(".repograph/cleanup-log.jsonl"))
            .unwrap()
            .lines()
            .count()
            == 2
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
#[tokio::test]
async fn discard_moves_unmarked_and_protected_assets_then_undo_restores_one_batch() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    fixture(root);
    let config = fs::read_to_string(root.join("repograph.toml")).unwrap();
    fs::write(root.join("repograph.toml"), format!("{config}\n[cleanup]\nsidecars=['{{path}}.import']\n")).unwrap();
    fs::write(root.join("lab/safe.png.import"), "sidecar").unwrap();
    let (addr, server) = app(root, false).await;
    assert_eq!(
        json_req(addr, "PATCH", "/api/catalog/asset?path=lab/approved.png", json!({"status":"approved"})).await.0,
        200
    );
    let paths = ["lab/safe.png", "lab/used.png", "lab/approved.png", "official/tile.png"];
    let before = send(addr, "GET", "/api/assets?limit=100", "", "").await.json();
    for path in paths {
        assert!(before["items"].as_array().unwrap().iter().any(|item| item["path"] == path));
    }
    let (status, discarded) = json_req(
        addr,
        "POST",
        "/api/cleanup/discard",
        json!({
            "paths":["lab/safe.png", "./lab/safe.png", "lab/used.png", "lab/approved.png", "official/tile.png", "missing.png", "README.md"],
            "reason":"  Selected assets  "
        }),
    ).await;
    assert_eq!(status, 200, "{discarded}");
    let batch = &discarded["batch"];
    assert_eq!(batch["reason"], "Selected assets");
    assert_eq!(batch["items"].as_array().unwrap().len(), 4);
    assert_eq!(discarded["skipped"], json!([
        {"path":"missing.png","reason":"missing"},
        {"path":"README.md","reason":"missing"}
    ]));
    for (path, reasons) in [
        ("lab/safe.png", json!([])),
        ("lab/used.png", json!(["used"])),
        ("lab/approved.png", json!(["approved"])),
        ("official/tile.png", json!(["protected_zone"])),
    ] {
        let item = batch["items"].as_array().unwrap().iter().find(|item| item["path"] == path).unwrap();
        assert_eq!(item["acknowledged_reasons"], reasons, "{path}");
        assert!(!root.join(path).exists(), "{path}");
    }
    assert_eq!(batch["items"][0]["sidecars"], json!(["lab/safe.png.import"]));
    assert!(!root.join("lab/safe.png.import").exists());
    let after = send(addr, "GET", "/api/assets?limit=100", "", "").await.json();
    for path in paths {
        assert!(!after["items"].as_array().unwrap().iter().any(|item| item["path"] == path));
    }
    let trash = send(addr, "GET", "/api/trash", "", "").await.json();
    assert_eq!(trash["batches"][0]["id"], batch["id"]);
    let (status, undo) = json_req(addr, "POST", "/api/undo", json!({})).await;
    assert_eq!(status, 200, "{undo}");
    assert_eq!(undo["files"], true);
    assert!(undo["revision"].is_string());
    for path in paths {
        assert_eq!(fs::read_to_string(root.join(path)).unwrap(), path);
    }
    assert_eq!(fs::read_to_string(root.join("lab/safe.png.import")).unwrap(), "sidecar");
    let restored = send(addr, "GET", "/api/assets?limit=100", "", "").await.json();
    for path in paths {
        assert!(restored["items"].as_array().unwrap().iter().any(|item| item["path"] == path));
    }
    let (status, undo) = json_req(addr, "POST", "/api/undo", json!({})).await;
    assert_eq!(status, 200, "{undo}");
    assert_eq!(undo["files"], false);
    server.abort();
}

#[tokio::test]
async fn discard_undo_rejects_external_catalog_and_config_changes() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    fixture(root);
    let (addr, server) = app(root, false).await;
    let (status, discarded) = json_req(addr, "POST", "/api/cleanup/discard", json!({"paths":["lab/safe.png"]})).await;
    assert_eq!(status, 200, "{discarded}");
    assert_eq!(discarded["batch"]["reason"], "");
    let settings = repograph_core::config::Settings::load(root, None).unwrap();
    let store = repograph_core::catalog::CatalogStore::new(root, &settings.config.scan, None).unwrap();
    store.update(None, |catalog| {
        catalog.assets.entry("lab/used.png".into()).or_default().review_note = "external".into();
        Ok(())
    }).unwrap();
    let (status, undo) = json_req(addr, "POST", "/api/undo", json!({})).await;
    assert_eq!(status, 409, "{undo}");
    assert!(!root.join("lab/safe.png").exists());
    assert!(root.join(".repograph/trash").join(discarded["batch"]["id"].as_str().unwrap()).exists());
    server.abort();

    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    fixture(root);
    let (addr, server) = app(root, false).await;
    assert_eq!(json_req(addr, "POST", "/api/cleanup/discard", json!({"paths":["lab/safe.png"]})).await.0, 200);
    let path = root.join("repograph.toml");
    let config = fs::read_to_string(&path).unwrap();
    fs::write(path, format!("{config}\n[project]\nname='changed'\n")).unwrap();
    let (status, undo) = json_req(addr, "POST", "/api/undo", json!({})).await;
    assert_eq!(status, 409, "{undo}");
    assert!(!root.join("lab/safe.png").exists());
    server.abort();
}

#[tokio::test]
async fn discard_undo_conflicts_without_partial_restore_and_can_be_retried() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    fixture(root);
    let (addr, server) = app(root, false).await;
    let (status, discarded) = json_req(
        addr, "POST", "/api/cleanup/discard", json!({"paths":["lab/safe.png","lab/used.png"]}),
    ).await;
    assert_eq!(status, 200, "{discarded}");
    fs::write(root.join("lab/used.png"), "replacement").unwrap();
    let (status, undo) = json_req(addr, "POST", "/api/undo", json!({})).await;
    assert_eq!(status, 409, "{undo}");
    assert!(!root.join("lab/safe.png").exists());
    assert_eq!(fs::read_to_string(root.join("lab/used.png")).unwrap(), "replacement");
    fs::remove_file(root.join("lab/used.png")).unwrap();
    let (status, undo) = json_req(addr, "POST", "/api/undo", json!({})).await;
    assert_eq!(status, 200, "{undo}");
    assert_eq!(undo["files"], true);
    assert_eq!(fs::read_to_string(root.join("lab/safe.png")).unwrap(), "lab/safe.png");
    assert_eq!(fs::read_to_string(root.join("lab/used.png")).unwrap(), "lab/used.png");
    server.abort();
}

#[tokio::test]
async fn discard_undo_checks_already_restored_files_and_keeps_remaining_batch_on_conflict() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    fixture(root);
    let (addr, server) = app(root, false).await;
    let (status, discarded) = json_req(
        addr, "POST", "/api/cleanup/discard", json!({"paths":["lab/safe.png","lab/used.png"]}),
    ).await;
    assert_eq!(status, 200, "{discarded}");
    let batch_id = &discarded["batch"]["id"];
    let (status, restored) = json_req(
        addr, "POST", "/api/trash/restore", json!({"batch_id":batch_id,"paths":["lab/safe.png"]}),
    ).await;
    assert_eq!(status, 200, "{restored}");
    fs::write(root.join("lab/safe.png"), "modified after restore").unwrap();
    let (status, undo) = json_req(addr, "POST", "/api/undo", json!({})).await;
    assert_eq!(status, 409, "{undo}");
    assert_eq!(fs::read_to_string(root.join("lab/safe.png")).unwrap(), "modified after restore");
    assert!(!root.join("lab/used.png").exists());
    fs::write(root.join("lab/safe.png"), "lab/safe.png").unwrap();
    let (status, undo) = json_req(addr, "POST", "/api/undo", json!({})).await;
    assert_eq!(status, 200, "{undo}");
    assert_eq!(undo["files"], true);
    assert_eq!(fs::read_to_string(root.join("lab/used.png")).unwrap(), "lab/used.png");
    server.abort();
}

#[tokio::test]
async fn empty_discard_does_not_add_an_undo_step() {
    let d = tempfile::tempdir().unwrap();
    fixture(d.path());
    let (addr, server) = app(d.path(), false).await;
    let (status, discarded) = json_req(
        addr, "POST", "/api/cleanup/discard", json!({"paths":["missing.png", "README.md"]}),
    ).await;
    assert_eq!(status, 200, "{discarded}");
    assert!(discarded["batch"].is_null());
    assert_eq!(discarded["skipped"].as_array().unwrap().len(), 2);
    assert_eq!(json_req(addr, "POST", "/api/undo", json!({})).await.0, 409);
    server.abort();
}

async fn readonly_flow(root: &Path) {
    let (addr, server) = app(root, true).await;
    for (m, url) in [
        ("PATCH", "/api/catalog/asset?path=lab/safe.png"),
        ("PATCH", "/api/catalog/assets"),
        ("POST", "/api/cleanup/apply"),
        ("POST", "/api/cleanup/discard"),
        ("POST", "/api/undo"),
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
