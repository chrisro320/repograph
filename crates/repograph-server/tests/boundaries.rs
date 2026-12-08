mod common;
use common::send;
use serde_json::{Value, json};
use std::{
    fs,
    future::Future,
    net::SocketAddr,
    path::Path,
    process::Command,
    time::{Duration, Instant},
};
fn run(f: impl Future<Output = ()>) {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(f);
}
async fn serve(root: &Path) -> (SocketAddr, tokio::task::JoinHandle<std::io::Result<()>>) {
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    let app = repograph_server::router(root.into(), None, None, addr.port(), false, None).unwrap();
    (addr, tokio::spawn(repograph_server::listen(l, app)))
}
async fn req(addr: SocketAddr, verb: &str, url: &str, input: Value, status: u16) -> Value {
    let r = send(addr, verb, url, "", &input.to_string()).await;
    assert_eq!(
        r.status,
        status,
        "{verb} {url}: {}",
        String::from_utf8_lossy(&r.body)
    );
    r.json()
}
#[test]
fn serving_a_worktree_subdirectory_disables_all_git_endpoints() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    let sub = root.join("subset");
    fs::create_dir(&sub).unwrap();
    fs::write(root.join("same.txt"), "not served").unwrap();
    fs::write(sub.join("same.txt"), "served").unwrap();
    for args in [
        vec!["init", "-q"],
        vec!["add", "--", "same.txt", "subset/same.txt"],
        vec![
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@invalid",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "-qm",
            "fixture",
        ],
    ] {
        assert!(
            Command::new("git")
                .arg("-C")
                .arg(root)
                .args(args)
                .output()
                .unwrap()
                .status
                .success()
        );
    }
    run(async {
        let (addr, task) = serve(&sub).await;
        for path in [
            "summary",
            "status",
            "log?path=same.txt",
            "commit?sha=HEAD",
            "diff?path=same.txt&rev=HEAD",
            "diff?path=same.txt&rev=WORKTREE",
            "blob?rev=HEAD&path=same.txt",
            "blob?rev=WORKTREE&path=same.txt",
        ] {
            let e = req(addr, "GET", &format!("/api/git/{path}"), Value::Null, 501).await;
            assert_eq!(e["error"]["code"], "git_unavailable");
        }
        let meta = req(addr, "GET", "/api/meta", Value::Null, 200).await;
        assert_eq!(meta["git_available"], false);
        assert_eq!(meta["project_name"], meta["repo_name"]);
        assert_eq!(
            send(addr, "GET", "/api/file?path=same.txt", "", "")
                .await
                .body,
            b"served"
        );
        task.abort();
    });
}
#[test]
fn meta_composition_counts_managed_files_and_follows_index_publication() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    fs::write(root.join("repograph.toml"), "[scan]\nnoise_dirs=['discard']\n").unwrap();
    fs::create_dir(root.join("discard")).unwrap();
    for path in ["image.png", "clip.ogg", "readme.md", "main.rs", "discard/hidden.png", "discard/hidden.md", "discard/hidden.rs"] {
        fs::write(root.join(path), path).unwrap();
    }
    run(async {
        let (addr, task) = serve(root).await;
        req(addr, "GET", "/api/overview", Value::Null, 200).await;
        let meta = req(addr, "GET", "/api/meta", Value::Null, 200).await;
        assert_eq!(meta["composition"], json!({"files":5,"media":2,"docs":1,"code":1}));
        fs::write(root.join("later.mp4"), "video").unwrap();
        req(addr, "POST", "/api/rescan", json!({}), 200).await;
        let version = meta["scan"]["version"].as_u64().unwrap();
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            let published = req(addr, "GET", "/api/meta", Value::Null, 200).await;
            if published["scan"]["version"].as_u64().unwrap() > version {
                assert_eq!(published["composition"], json!({"files":6,"media":3,"docs":1,"code":1}));
                break;
            }
            assert_eq!(published["composition"], meta["composition"]);
            assert!(Instant::now() < deadline, "rescan was not published");
            tokio::time::sleep(Duration::from_millis(15)).await;
        }
        task.abort();
    });
}

#[test]
fn referenced_or_protected_zone_sidecar_guards_asset_basket_plan_and_apply() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    fs::create_dir(root.join("lab")).unwrap();
    fs::create_dir(root.join("docs")).unwrap();
    fs::write(root.join("repograph.toml"), "[cleanup]\nsidecars=['{path}.import','{path}.uid']\n[zones.lab]\npaths=['lab']\nrole='experiment'\n[zones.spec]\npaths=['docs','lab/y.png.uid']\nrole='canonical'\n[references]\nextensions=['md']\n").unwrap();
    for p in [
        "lab/x.png",
        "lab/x.png.import",
        "lab/y.png",
        "lab/z.png",
        "lab/z.png.uid",
    ] {
        fs::write(root.join(p), p).unwrap();
    }
    run(async {
        let (addr, task) = serve(root).await;
        let mark = json!({"cleanup":"to_clean"});
        for p in ["x", "y"] {
            req(
                addr,
                "PATCH",
                &format!("/api/catalog/asset?path=lab/{p}.png"),
                mark.clone(),
                200,
            )
            .await;
        }
        fs::write(root.join("lab/y.png.uid"), b"uid").unwrap();
        fs::write(
            root.join("docs/canonical.md"),
            "[settings](../lab/x.png.import)\n[also protected](../lab/z.png.uid)",
        )
        .unwrap();
        let stale = req(addr, "GET", "/api/cleanup/plan", Value::Null, 200).await;
        let items: Vec<_> = stale["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| json!({"path":i["path"],"sha256":i["sha256"]}))
            .collect();
        let res = req(
            addr,
            "POST",
            "/api/cleanup/apply",
            json!({"items":items,"reason":"fixture"}),
            200,
        )
        .await;
        assert!(res["batch"].is_null());
        assert_eq!(
            res["skipped"],
            json!([{"path":"lab/x.png","reason":"protected"},{"path":"lab/y.png","reason":"protected"}])
        );
        let plan = req(addr, "GET", "/api/cleanup/plan", Value::Null, 200).await;
        assert_eq!(plan["protected"], 2);
        assert_eq!(plan["bytes"], 0);
        for (n, (p, reason)) in [("x", "used"), ("y", "protected_zone")]
            .into_iter()
            .enumerate()
        {
            assert_eq!(plan["items"][n]["risk"], "protected");
            assert_eq!(plan["items"][n]["reasons"], json!([reason]));
            assert_eq!(
                req(
                    addr,
                    "GET",
                    &format!("/api/asset?path=lab/{p}.png"),
                    Value::Null,
                    200
                )
                .await["protect"],
                json!([reason])
            );
        }
        let e = req(
            addr,
            "PATCH",
            "/api/catalog/asset?path=lab/z.png",
            mark.clone(),
            422,
        )
        .await;
        assert_eq!(e["error"]["code"], "protected");
        assert!(e["error"]["message"].as_str().unwrap().contains("used"));
        let bulk = req(
            addr,
            "PATCH",
            "/api/catalog/assets",
            json!({"paths":["lab/z.png"],"patch":mark}),
            200,
        )
        .await;
        assert_eq!(
            bulk["item"]["rejected"],
            json!([{"path":"lab/z.png","zone":"lab","role":"experiment","reasons":["used"],"evidence":{
                "hard":[{"from":"docs/canonical.md","line":2,"kind":"md_link","source":"official"}],
                "hard_total":1,"soft":[],"soft_total":0,"via_dir":0}}])
        );
        task.abort();
    });
}
#[test]
fn unreadable_trash_batch_does_not_hide_a_valid_batch() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    let top = root.join(".repograph/trash");
    let good = "tr-20260101-010100-abcd";
    let bad = "tr-20260101-010101-abcd";
    for id in [bad, good] {
        fs::create_dir_all(top.join(id)).unwrap();
    }
    fs::write(top.join(bad).join("manifest.json"), b"garbage").unwrap();
    fs::write(top.join(good).join("manifest.json"),json!({"id":good,"created_at":"2026-01-01T01:01:00Z","reason":"fixture","items":[],"restored":[],"bytes":0}).to_string()).unwrap();
    run(async {
        let (addr, task) = serve(root).await;
        let v = req(addr, "GET", "/api/trash", Value::Null, 200).await;
        assert_eq!(v["batches"].as_array().unwrap().len(), 1);
        assert_eq!(v["batches"][0]["id"], good);
        task.abort();
    });
}
#[test]
fn oversized_png_header_returns_415_before_raster_allocation() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    for (file, ihdr) in [
        (
            "60000.png",
            b"\x00\x00\xea\x60\x00\x00\xea\x60\x08\x02\x00\x00\x00\x0f\xb0\xe2\x15",
        ),
        (
            "narrow.png",
            b"\x00\x00\x00\x01\x00\x00\x52\x08\x08\x02\x00\x00\x00\x03\x32\xfa\x88",
        ),
    ] {
        let bytes=[b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR".as_slice(),ihdr,b"\x00\x00\x00\x0cIDAT\x78\x9c\x63\x60\x60\x60\x00\x00\x00\x04\x00\x01\xf6\x17\x38\x55\x00\x00\x00\x00IEND\xae\x42\x60\x82"].concat();
        fs::write(root.join(file), bytes).unwrap();
    }
    run(async {
        let (addr, task) = serve(root).await;
        req(addr, "GET", "/api/overview", Value::Null, 200).await;
        let start = Instant::now();
        for p in ["60000.png", "narrow.png"] {
            let err = req(
                addr,
                "GET",
                &format!("/api/thumb?path={p}&w=160"),
                Value::Null,
                415,
            )
            .await;
            let msg = err["error"]["message"].as_str().unwrap();
            assert!(
                msg.contains("limit") || msg.contains("dimension") || msg.contains("memory"),
                "{msg}"
            );
        }
        assert!(start.elapsed() < Duration::from_secs(3));
        task.abort();
    });
    fs::remove_dir_all(repograph_core::thumbs::cache::location(root).unwrap()).unwrap();
}
