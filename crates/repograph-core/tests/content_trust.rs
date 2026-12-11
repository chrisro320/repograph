use repograph_core::{
    api::*,
    assets,
    catalog::{
        CatalogStore,
        suggestions::{self, Decision, Filter},
    },
    classify, cleanup,
    config::Settings,
    hygiene::HygieneView,
    index::Index,
    overview, sets,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{fs, path::Path};

fn scan(root: &Path) -> Index {
    Index::build(root.into(), Settings::load(root, None).unwrap()).unwrap()
}
fn submit(i: &Index, c: &mut CatalogFile, path: &str) {
    let sha256 = hex::encode(Sha256::digest(fs::read(i.repo.root.join(path)).unwrap()));
    let input = serde_json::from_value(
        json!({"items":[{"path":path,"sha256":sha256,"category":"art","reason":"shape","confidence":1}]}),
    )
    .unwrap();
    suggestions::submit(&i.repo, c, &input, "test").unwrap();
}
fn setup() -> (tempfile::TempDir, CatalogStore) {
    let d = tempfile::tempdir().unwrap();
    fs::write(
        d.path().join("repograph.toml"),
        "[taxonomy]\nassets=[{id='art',label='Art'}]\ndocs=[{id='art',label='Art'}]\n",
    )
    .unwrap();
    let store = CatalogStore::new(d.path(), &Default::default(), None).unwrap();
    (d, store)
}

#[test]
fn doc_replacement_survives_edits_and_missing_files_until_resolved() {
    for removed in ["old.md", "new.md"] {
        let (dir, store) = setup();
        let root = dir.path();
        let store = store.with_history(std::sync::Arc::new(
            repograph_core::catalog::UndoHistory::new(root, None).unwrap(),
        ));
        fs::write(root.join("old.md"), "# Earlier rules").unwrap();
        fs::write(root.join("new.md"), "# Current rules").unwrap();
        let first = scan(root);
        let old = "old.md";
        let patch = |path: &str, fields: Value| {
            let input = serde_json::from_value(fields).unwrap();
            store.patch(None, |c| c.patch_doc(&first.repo, path, &input).map(|e| e.map(|_| ())))
        };
        patch(old, json!({"maturity":"settled"})).unwrap();
        patch(old, json!({"replaced_by":"new.md"})).unwrap();
        assert!(patch("new.md", json!({"replaced_by":old})).is_err());
        let (_, c) = store.read().unwrap();
        assert_eq!(c.docs[old].replaced_by.as_deref(), Some("new.md"));
        assert_eq!(first.doc_detail(&c, "", "new.md").unwrap().replaces[0].path, old);
        assert_eq!(fs::read_to_string(root.join(old)).unwrap(), "# Earlier rules");
        assert_eq!(fs::read_to_string(root.join("new.md")).unwrap(), "# Current rules");
        store.undo(None, |_| Ok(())).unwrap();
        assert!(store.read().unwrap().1.docs[old].replaced_by.is_none());
        patch(old, json!({"replaced_by":"new.md"})).unwrap();
        fs::write(root.join(old), "# Earlier rules\nA correction").unwrap();
        fs::write(root.join("new.md"), "# Revised rules").unwrap();
        let edited = scan(root);
        store.reconcile(&edited, Some(&first.repo)).unwrap();
        let (_, c) = store.read().unwrap();
        let detail = edited.doc_detail(&c, "", old).unwrap();
        assert_eq!(detail.classification.maturity, Some(Maturity::Settled));
        assert_eq!(detail.classification.replaced_by.unwrap().title, "Revised rules");
        fs::remove_file(root.join(removed)).unwrap();
        let remaining = scan(root);
        store.reconcile(&remaining, Some(&edited.repo)).unwrap();
        let (_, c) = store.read().unwrap();
        assert_eq!(c.docs[old].replaced_by.as_deref(), Some("new.md"));
        if removed == old {
            assert!(remaining.doc_detail(&c, "", "new.md").unwrap().replaces.is_empty());
        } else {
            let pending = || {
                let (_, c) = store.read().unwrap();
                let detail = remaining.doc_detail(&c, "", old).unwrap();
                assert_eq!(detail.classification.pending_replaced_by, Some("new.md"));
                assert!(detail.classification.replaced_by.is_none());
                let shelves = serde_json::to_value(remaining.doc_shelves(&c)).unwrap();
                assert_eq!(shelves["current"], json!([]));
                let list = serde_json::to_value(remaining.doc_summaries(&c)).unwrap();
                assert_eq!(list[0]["pending_replaced_by"], "new.md");
            };
            pending();
            patch(old, json!({"replaced_by":null})).unwrap();
            let (_, c) = store.read().unwrap();
            let shelves = serde_json::to_value(remaining.doc_shelves(&c)).unwrap();
            assert_eq!(shelves["current"][0]["path"], old);
            store.undo(None, |_| Ok(())).unwrap();
            pending();
            fs::write(root.join("replacement.md"), "# Replacement").unwrap();
            let restored = scan(root);
            let patch = serde_json::from_value(json!({"replaced_by":"replacement.md"})).unwrap();
            store.patch(None, |c| c.patch_doc(&restored.repo, old, &patch).map(|e| e.map(|_| ()))).unwrap();
            let (_, c) = store.read().unwrap();
            assert_eq!(restored.doc_detail(&c, "", old).unwrap().classification.replaced_by.unwrap().path, "replacement.md");
            store.undo(None, |_| Ok(())).unwrap();
            pending();
        }
    }
}

#[test]
fn renamed_document_remains_the_only_adoptable_version() {
    let (dir, store) = setup();
    let root = dir.path();
    fs::write(root.join("old.md"), "# Old").unwrap();
    fs::write(root.join("current.md"), "# Current").unwrap();
    let first = scan(root);
    for (path, fields) in [
        ("current.md", json!({"maturity":"settled"})),
        ("old.md", json!({"maturity":"settled","replaced_by":"current.md"})),
    ] {
        let patch = serde_json::from_value(fields).unwrap();
        store.patch(None, |c| c.patch_doc(&first.repo, path, &patch).map(|e| e.map(|_| ()))).unwrap();
    }
    let assert_current = |index: &Index, path: &str| {
        let (_, c) = store.read().unwrap();
        let shelves = serde_json::to_value(index.doc_shelves(&c)).unwrap();
        assert_eq!(shelves["current"], json!([{"path":path,"title":"Current"}]));
        let list = serde_json::to_value(index.doc_summaries(&c)).unwrap();
        let adopted: Vec<_> = list.as_array().unwrap().iter()
            .filter(|d| d["maturity"] == "settled" && d["replaced_by"].is_null() && d["pending_replaced_by"].is_null())
            .map(|d| &d["path"]).collect();
        assert_eq!(adopted, [&json!(path)]);
    };
    assert_current(&first, "current.md");
    fs::rename(root.join("current.md"), root.join("renamed.md")).unwrap();
    let renamed = scan(root);
    assert_eq!(store.reconcile(&renamed, Some(&first.repo)).unwrap(), 1);
    assert_current(&renamed, "renamed.md");
    fs::create_dir(root.join("folder")).unwrap();
    for path in ["old.md", "renamed.md"] {
        fs::rename(root.join(path), root.join("folder").join(path)).unwrap();
    }
    let moved = scan(root);
    assert_eq!(store.reconcile(&moved, Some(&renamed.repo)).unwrap(), 2);
    assert_current(&moved, "folder/renamed.md");
    let (_, c) = store.read().unwrap();
    assert_eq!(c.docs["folder/old.md"].replaced_by.as_deref(), Some("folder/renamed.md"));
    assert_eq!(moved.doc_detail(&c, "", "folder/renamed.md").unwrap().replaces[0].path, "folder/old.md");
}

fn claim_docs(i: &Index, c: &CatalogFile) -> Value {
    serde_json::to_value(classify::pending(i, c, Scope::Docs, &[], 0, 40).unwrap()).unwrap()
}

#[test]
fn replaced_doc_is_requeued_not_bound_to_the_new_contents() {
    let (d, store) = setup();
    let file = d.path().join("brief.md");
    fs::write(&file, "# Art\nCharacter sketches").unwrap();
    let i = scan(d.path());
    let (rev, c) = store.read().unwrap();
    let order = claim_docs(&i, &c);
    let item = &order["items"][0];
    assert!(item["excerpt"].as_str().unwrap().contains("sketches"));
    fs::write(file, "# Audio\nSound cues").unwrap();
    let input = serde_json::from_value(json!({"items":[{
        "path":item["path"],"sha256":item["sha256"],"category":"art",
        "reason":"Character sketches","confidence":1
    }]}))
    .unwrap();
    let result = suggestions::submit_batch(&store, None, &i.repo, &input, "agent").unwrap();
    assert_eq!(result.report.written, 0);
    assert_eq!(
        serde_json::to_value(result).unwrap()["requeued"],
        json!(["brief.md"])
    );
    let (unchanged, c) = store.read().unwrap();
    assert_eq!(unchanged, rev);
    assert!(c.docs.is_empty());
    let fresh = claim_docs(&scan(d.path()), &c);
    assert_eq!(fresh["items"][0]["path"], item["path"]);
    assert_ne!(fresh["items"][0]["sha256"], item["sha256"]);
    assert!(
        fresh["items"][0]["excerpt"]
            .as_str()
            .unwrap()
            .contains("Sound cues")
    );
}

#[test]
fn changed_row_does_not_block_its_batch() {
    let (d, store) = setup();
    for n in 0..40 {
        fs::write(d.path().join(format!("{n:02}.png")), [n]).unwrap();
    }
    let i = scan(d.path());
    let (_, c) = store.read().unwrap();
    let order = classify::pending(&i, &c, Scope::Assets, &[], 0, 40).unwrap();
    let items: Vec<_> = order.items.iter().map(|item| {
        json!({"path":item.path,"sha256":item.sha256,"category":"art","reason":"shape","confidence":1})
    }).collect();
    fs::write(d.path().join("17.png"), [99]).unwrap();
    let input = serde_json::from_value(json!({"items":items})).unwrap();
    let result = suggestions::submit_batch(&store, None, &i.repo, &input, "agent").unwrap();
    assert_eq!(result.report.written, 39);
    assert_eq!(result.report.requeued, ["17.png"]);
    assert!(result.report.rejected.is_empty());
    let (_, c) = store.read().unwrap();
    assert_eq!(c.assets.len(), 39);
    for item in order.items.iter().filter(|item| item.path != "17.png") {
        assert_eq!(c.assets[item.path].suggestion.as_ref().unwrap().sha256, Some(item.sha256));
    }
    let next = scan(d.path());
    let pending = classify::pending(&next, &c, Scope::Assets, &[], 0, 40).unwrap();
    assert_eq!(pending.items.len(), 1);
    assert_eq!(pending.items[0].path, "17.png");
    assert_eq!(pending.items[0].sha256.to_string(), hex::encode(Sha256::digest([99])));
}

#[test]
fn a_legacy_submission_is_rejected_with_instructions_not_a_live_fingerprint() {
    let (d, store) = setup();
    fs::write(d.path().join("brief.md"), "Audio").unwrap();
    let (rev, _) = store.read().unwrap();
    let input = serde_json::from_value(json!({"items":[{
        "path":"brief.md","category":"art","reason":"Character sketches","confidence":1
    }]})).unwrap();
    let result = suggestions::submit_batch(&store, None, &scan(d.path()).repo, &input, "old agent").unwrap();
    let report = serde_json::to_value(result).unwrap();
    assert_eq!(report["written"], 0);
    assert_eq!(report["rejected"][0]["path"], "brief.md");
    let error = report["rejected"][0]["error"].as_str().unwrap();
    assert!(error.contains("sha256") && error.contains("work order"));
    assert_eq!(store.read().unwrap().0, rev);
}

#[test]
fn a_cached_excerpt_identifies_its_original_bytes_even_after_lossy_decoding() {
    let (d, _) = setup();
    let file = d.path().join("brief.md");
    let bytes = b"# Art\nSketch \xff";
    fs::write(&file, bytes).unwrap();
    let i = scan(d.path());
    fs::write(file, "# Audio").unwrap();
    let order = claim_docs(&i, &CatalogFile::default());
    let item = &order["items"][0];
    assert!(item["excerpt"].as_str().unwrap().contains("Sketch �"));
    assert_eq!(item["sha256"], hex::encode(Sha256::digest(bytes)));
}

#[test]
fn one_backfill_then_a_unique_directory_move_rekeys_records_and_set_together() {
    let (d, store) = setup();
    let root = d.path();
    fs::create_dir(root.join("before")).unwrap();
    for (file, bytes) in [("a.png", "art"), ("b.jpg", "photo"), ("doc.md", "# Notes")] {
        fs::write(root.join("before").join(file), bytes).unwrap();
    }
    let first = scan(root);
    let (_, id) = store
        .update(None, |c| {
            sets::create(
                &first.repo,
                c,
                &serde_json::from_value(
                    json!({"title":"Set","paths":["before/a.png","before/b.jpg"],"category":"art"}),
                )?,
            )?;
            let id = c.sets.keys().next().unwrap().clone();
            let s = c.sets.get_mut(&id).unwrap();
            s.cover = Some("before/b.jpg".into());
            s.roles.insert("before/a.png".into(), "concept".into());
            c.assets.clear();
            c.assets.insert(
                "before/a.png".into(),
                AssetMeta {
                    status: EffectiveStatus::Status(AssetStatus::Approved),
                    category: Some("art".into()),
                    category_source: Some(CatalogSource::Human),
                    ..Default::default()
                },
            );
            submit(&first, c, "before/doc.md");
            let doc = c.docs.get_mut("before/doc.md").unwrap();
            doc.sha256 = None;
            doc.suggestion.as_mut().unwrap().sha256 = None;
            Ok(id)
        })
        .unwrap();
    let inode = || repograph_core::platform::file_tag(&fs::File::open(&store.path).unwrap()).unwrap();
    let before = inode();
    assert_eq!(store.reconcile(&first, None).unwrap(), 0);
    let filled = inode();
    assert_ne!(before, filled);
    let (rev, c) = store.read().unwrap();
    let a = &c.assets["before/a.png"];
    assert!(a.sha256.is_some());
    assert_eq!(a.sha256, a.status_sha256);
    assert!(c.assets["before/b.jpg"].sha256.is_some());
    let doc = &c.docs["before/doc.md"];
    assert!(doc.sha256.is_some());
    assert_eq!(doc.sha256, doc.suggestion.as_ref().unwrap().sha256);
    assert_eq!(store.reconcile(&first, None).unwrap(), 0);
    assert_eq!(inode(), filled);
    assert_eq!(store.read().unwrap().0, rev);
    fs::rename(root.join("before"), root.join("after")).unwrap();
    let next = scan(root);
    assert_eq!(store.reconcile(&next, Some(&first.repo)).unwrap(), 3);
    let (_, c) = store.read().unwrap();
    let set = &c.sets[&id];
    assert_eq!(set.members, ["after/a.png", "after/b.jpg"]);
    assert_eq!(set.cover.as_deref(), Some("after/b.jpg"));
    assert_eq!(set.roles.len(), 1);
    assert_eq!(set.roles["after/a.png"], "concept");
    let hygiene = HygieneView::default();
    let a = assets::detail(&next, &hygiene, &c, "after/a.png", None).unwrap();
    assert_eq!(a.item.status, "approved");
    assert_eq!(a.item.classification.category, Some("art"));
    assert!(!a.item.content_changed);
    assert!(c.docs["after/doc.md"].suggestion.is_some());
    assert!(!c.assets.contains_key("before/a.png"));
}
#[test]
fn duplicates_on_either_side_are_not_moves() {
    let (d, store) = setup();
    let root = d.path();
    for (path, bytes) in [("a.png", "one"), ("b.png", "two"), ("c.png", "two")] {
        fs::write(root.join(path), bytes).unwrap();
    }
    let old = scan(root);
    store
        .update(None, |c| {
            for p in ["a.png", "b.png", "c.png"] {
                submit(&old, c, p);
            }
            Ok(())
        })
        .unwrap();
    for p in ["a.png", "b.png", "c.png"] {
        fs::remove_file(root.join(p)).unwrap();
    }
    for (p, bytes) in [
        ("new1.png", "one"),
        ("new2.png", "one"),
        ("new3.png", "two"),
    ] {
        fs::write(root.join(p), bytes).unwrap();
    }
    let i = scan(root);
    let rev = store.read().unwrap().0;
    assert_eq!(store.reconcile(&i, Some(&old.repo)).unwrap(), 0);
    assert_eq!(store.read().unwrap().0, rev);
}
#[test]
fn changed_content_revokes_only_approval_and_suggestions_until_reviewed_again() {
    let (d, store) = setup();
    let root = d.path();
    let mut c = CatalogFile::default();
    for p in ["asset.png", "notes.md"] {
        fs::write(root.join(p), "v1").unwrap();
    }
    let old = scan(root);
    let approve = serde_json::from_value(json!({"status":"approved"})).unwrap();
    cleanup::patch_one(&old.repo, &old.refs, &mut c, "asset.png", &approve).unwrap();
    c.patch_doc(
        &old.repo,
        "notes.md",
        &serde_json::from_value(json!({"maturity":"settled"})).unwrap(),
    )
    .unwrap();
    let paths = ["asset.png".to_string(), "notes.md".to_string()];
    for p in &paths {
        submit(&old, &mut c, p);
        fs::write(root.join(p), "different content").unwrap();
    }
    let (rev, ()) = store
        .update(None, |disk| {
            *disk = c;
            Ok(())
        })
        .unwrap();
    let (unchanged, reviewed) = store
        .patch(Some(&rev), |c| {
            suggestions::review(
                &old.repo,
                c,
                Some(&paths),
                Decision::Accept,
                &Filter::default(),
            )
        })
        .unwrap();
    assert_eq!(unchanged, rev);
    assert_eq!(
        serde_json::to_value(reviewed).unwrap(),
        json!({"accepted":[],"skipped":[{"path":"asset.png","reason":"no_suggestion"},{"path":"notes.md","reason":"no_suggestion"}]})
    );
    let (_, mut c) = store.read().unwrap();
    let i = scan(root);
    let h = HygieneView::default();
    let a = assets::detail(&i, &h, &c, "asset.png", None).unwrap();
    assert_eq!(a.item.status, "in_review");
    assert!(a.item.content_changed);
    assert!(!a.item.protect.contains(&ProtectReason::Approved));
    assert_eq!(
        a.meta.as_ref().unwrap().status,
        EffectiveStatus::Status(AssetStatus::Approved)
    );
    assert!(a.meta.as_ref().unwrap().suggestion.is_none());
    assert!(a.item.classification.suggestion.is_none());
    assert_eq!(
        assets::page(
            &i,
            &h,
            &c,
            &assets::AssetQuery {
                suggested: true,
                ..Default::default()
            }
        )
        .unwrap()
        .total,
        0
    );
    let over =
        serde_json::to_value(overview::build(&i, &Hygiene::default(), &c, None).unwrap()).unwrap();
    assert_eq!(over["catalog"]["by_status"]["in_review"], 1);
    assert_eq!(over["catalog"]["by_status"]["approved"], 0);
    for (scope, path) in [(Scope::Assets, "asset.png"), (Scope::Docs, "notes.md")] {
        assert_eq!(
            classify::pending(&i, &c, scope, &[], 0, 10).unwrap().items[0].path,
            path
        );
    }
    let doc = serde_json::to_value(i.doc_detail(&c, "rev", "notes.md").unwrap()).unwrap();
    assert_eq!(doc["maturity"], "settled");
    assert_eq!(doc["suggestion"], Value::Null);
    cleanup::patch_one(&i.repo, &i.refs, &mut c, "asset.png", &approve).unwrap();
    let a = assets::detail(&i, &h, &c, "asset.png", None).unwrap();
    assert_eq!(a.item.status, "approved");
    assert!(!a.item.content_changed);
    assert!(a.item.protect.contains(&ProtectReason::Approved));
    submit(&i, &mut c, "asset.png");
    assert!(
        assets::detail(&i, &h, &c, "asset.png", None)
            .unwrap()
            .item
            .classification
            .suggestion
            .is_some()
    );
}
