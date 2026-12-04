mod common;

use common::send;
use serde_json::{Value, json};
use std::{fs, future::Future, net::SocketAddr, os::unix::fs::MetadataExt, path::PathBuf};

const OLD: &str = "2001-02-03T04:05:06.000Z";
const PLANNED: &str = "/api/catalog/planned/pl-12345678";
const ASSET: &str = "/api/catalog/asset?path=lab/a.png";
const BULK: &str = "/api/catalog/assets";

fn provenance() -> Value {
    json!({"tool":"tool","model":"m","prompt":"p","seed":"7","ref_ids":"r","human_edit_note":"e"})
}
fn asset(cleanup: Value) -> Value {
    json!({"status":"in_review","category":null,"category_source":null,"fields":{},"suggestion":null,"review_note":"read","tags":["tag"],"cleanup":cleanup,"provenance":provenance(),"updated_at":OLD})
}
fn seed() -> Value {
    json!({"version":2,"docs":{},"assets":{"lab/a.png":asset(json!("to_clean")),"lab/b.png":asset(Value::Null)},"planned":[{
        "id":"pl-12345678","title":"tile","category":null,"target_path":"lab/a.png","used_in_hint":"hint","prompt_brief":"brief","priority":"high","status":"planned","note":"note","created_at":OLD,"updated_at":OLD
    }]})
}
struct Fixture {
    _root: tempfile::TempDir,
    catalog: PathBuf,
    addr: SocketAddr,
    server: tokio::task::JoinHandle<std::io::Result<()>>,
}
impl Fixture {
    async fn new(seeded: bool) -> Self {
        let root = tempfile::tempdir().unwrap();
        let r = root.path();
        fs::create_dir(r.join("lab")).unwrap();
        fs::write(
            r.join("repograph.toml"),
            "[zones.lab]\npaths=['lab']\nrole='experiment'\n",
        )
        .unwrap();
        fs::write(r.join("doc.md"), "![used](lab/protected.png)").unwrap();
        for p in ["a.png", "b.png", "protected.png"] {
            fs::write(r.join("lab").join(p), p).unwrap();
        }
        let catalog = r.join(".repograph/catalog.json");
        if seeded {
            fs::create_dir(catalog.parent().unwrap()).unwrap();
            // Deliberately non-canonical: semantic no-ops must preserve even hand-formatted bytes.
            fs::write(&catalog, serde_json::to_vec(&seed()).unwrap()).unwrap();
        }
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = l.local_addr().unwrap();
        let router = repograph_server::router(r.into(), None, None, addr.port(), false, None).unwrap();
        let server = tokio::spawn(repograph_server::listen(l, router));
        Self {
            _root: root,
            catalog,
            addr,
            server,
        }
    }
    async fn revision(&self) -> String {
        send(self.addr, "GET", "/api/catalog/planned", "", "")
            .await
            .json()["revision"]
            .as_str()
            .unwrap()
            .to_owned()
    }
    async fn patch(&self, url: &str, revision: &str, input: Value, status: u16) -> Value {
        let r = send(
            self.addr,
            "PATCH",
            url,
            &format!("If-Match: {revision}\r\n"),
            &input.to_string(),
        )
        .await;
        let body = r.json();
        assert_eq!(r.status, status, "{body}");
        body
    }
    fn snapshot(&self) -> (u64, i64, i64, Vec<u8>) {
        let m = fs::metadata(&self.catalog).unwrap();
        (
            m.ino(),
            m.mtime(),
            m.mtime_nsec(),
            fs::read(&self.catalog).unwrap(),
        )
    }
    fn disk(&self) -> Value {
        serde_json::from_slice(&fs::read(&self.catalog).unwrap()).unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        self.server.abort();
    }
}
fn run(f: impl Future<Output = ()>) {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(f);
}

#[test]
fn empty_document_patch_does_not_register_a_document_or_advance_the_revision() {
    run(async {
        let url = "/api/catalog/doc?path=doc.md";
        let f = Fixture::new(false).await;
        let unchanged = f.patch(url, "empty", json!({}), 200).await;
        assert_eq!(unchanged["revision"], "empty");
        assert_eq!(unchanged["item"]["note"], "");
        assert!(!f.catalog.parent().unwrap().exists());

        let f = Fixture::new(true).await;
        let rev = f.revision().await;
        let before = f.snapshot();
        let unchanged = f.patch(url, &rev, json!({}), 200).await;
        assert_eq!(unchanged["revision"], rev);
        assert_eq!(f.snapshot(), before);
        assert_eq!(f.disk()["docs"], json!({}));
    });
}

#[test]
fn document_revision_matches_the_annotations_snapshot_and_guards_the_next_write() {
    run(async {
        let f = Fixture::new(false).await;
        let detail = || async {
            send(f.addr, "GET", "/api/doc?path=doc.md", "", "")
                .await
                .json()
        };
        let before = detail().await;
        assert_eq!(before["revision"], "empty");
        assert!(before["maturity"].is_null());
        let patch = "/api/catalog/doc?path=doc.md";
        let rev = before["revision"].as_str().unwrap();
        let changed = f
            .patch(patch, rev, json!({"maturity":"settled"}), 200)
            .await;
        let after = detail().await;
        assert_eq!(after["revision"], changed["revision"]);
        assert_eq!(after["maturity"], "settled");
        assert_eq!(after["maturity_source"], "human");
        f.patch(patch, rev, json!({"maturity":"discussing"}), 409)
            .await;
        f.patch(
            patch,
            after["revision"].as_str().unwrap(),
            json!({"maturity":"discussing"}),
            200,
        )
        .await;
    });
}

#[test]
fn no_op_asset_and_planned_patches_keep_revision_timestamp_inode_and_original_bytes() {
    run(async {
        let f = Fixture::new(true).await;
        let rev = f.revision().await;
        let snapshot = f.snapshot();
        let same_asset = json!({"status":"in_review","category":null,"review_note":"read","tags":["tag"],"cleanup":"to_clean","provenance":provenance()});
        let same_planned = json!({"title":"tile","category":null,"target_path":"./lab/a.png","used_in_hint":"hint","prompt_brief":"brief","priority":"high","status":"planned","note":"note"});
        for (url, patch) in [
            (ASSET, same_asset.clone()),
            (PLANNED, same_planned),
            (ASSET, json!({})),
            (PLANNED, json!({})),
        ] {
            let r = f.patch(url, &rev, patch, 200).await;
            assert_eq!(r["revision"], rev);
            assert_eq!(r["item"]["updated_at"], OLD);
            assert_eq!(f.snapshot(), snapshot);
        }
        let changed = f
            .patch(
                PLANNED,
                &rev,
                json!({"title":"new title","note":"new note"}),
                200,
            )
            .await;
        assert_ne!(changed["revision"], rev);
        assert_ne!(changed["item"]["updated_at"], OLD);
        assert_eq!(changed["item"]["note"], "new note");
        let after = f.snapshot();
        let stale = f.patch(ASSET, &rev, same_asset, 409).await;
        assert_eq!(stale["error"]["code"], "conflict");
        assert_eq!(f.snapshot(), after);
    });
}

#[test]
fn mixed_bulk_patch_timestamps_only_changes_and_still_lists_all_accepted_on_repeat() {
    run(async {
        let f = Fixture::new(true).await;
        let rev = f.revision().await;
        let input = json!({"paths":["lab/a.png","./lab/a.png","lab/b.png","lab/protected.png"],"patch":{"cleanup":"to_clean"}});
        let first = f.patch(BULK, &rev, input.clone(), 200).await;
        assert_ne!(first["revision"], rev);
        assert_eq!(
            first["item"],
            json!({"updated":["lab/a.png","lab/b.png"],"rejected":[{"path":"lab/protected.png","reasons":["used"]}]})
        );
        let disk = f.disk();
        assert_eq!(disk["assets"]["lab/a.png"]["updated_at"], OLD);
        assert_ne!(disk["assets"]["lab/b.png"]["updated_at"], OLD);
        let snapshot = f.snapshot();
        let again = f
            .patch(BULK, first["revision"].as_str().unwrap(), input, 200)
            .await;
        assert_eq!(again, first);
        assert_eq!(f.snapshot(), snapshot);
    });
}

#[test]
fn empty_and_fully_rejected_bulk_do_not_create_a_missing_catalog() {
    run(async {
        let f = Fixture::new(false).await;
        for paths in [json!([]), json!(["lab/protected.png"])] {
            let r = f
                .patch(
                    BULK,
                    "empty",
                    json!({"paths":paths,"patch":{"cleanup":"to_clean"}}),
                    200,
                )
                .await;
            assert_eq!(r["revision"], "empty");
            assert_eq!(r["item"]["updated"], json!([]));
            assert!(!f.catalog.parent().unwrap().exists());
        }
        // An accepted upsert for a new asset is a real change even if every supplied field equals the defaults.
        let r = f.patch(ASSET, "empty", json!({"category":null}), 200).await;
        assert_ne!(r["revision"], "empty");
        assert_eq!(f.disk()["assets"]["lab/a.png"], r["item"]);
    });
}

#[test]
fn bulk_basket_marks_leave_assets_unreviewed_until_an_explicit_status_patch() {
    run(async {
        let f = Fixture::new(false).await;
        let overview = || async { send(f.addr, "GET", "/api/overview", "", "").await.json() };
        let baseline = overview().await;
        let r = f
            .patch(
                BULK,
                "empty",
                json!({"paths":["lab/a.png","lab/b.png"],"patch":{"cleanup":"to_clean"}}),
                200,
            )
            .await;
        for path in ["lab/a.png", "lab/b.png"] {
            assert_eq!(f.disk()["assets"][path]["status"], "unreviewed");
        }
        let marked = overview().await;
        assert_eq!(
            marked["catalog"]["by_status"],
            baseline["catalog"]["by_status"]
        );
        assert_eq!(
            marked["zones"][0]["review_todo"],
            baseline["zones"][0]["review_todo"]
        );
        let changed = f
            .patch(
                ASSET,
                r["revision"].as_str().unwrap(),
                json!({"status":"in_review"}),
                200,
            )
            .await;
        assert_eq!(changed["item"]["status"], "in_review");
        assert_eq!(overview().await["zones"][0]["review_todo"], 1);
    });
}
