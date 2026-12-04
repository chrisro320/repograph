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
use std::{fs, os::unix::fs::MetadataExt, path::Path};

fn scan(root: &Path) -> Index {
    Index::build(root.into(), Settings::load(root, None).unwrap()).unwrap()
}
fn submit(i: &Index, c: &mut CatalogFile, path: &str) {
    let input = serde_json::from_value(
        json!({"items":[{"path":path,"category":"art","reason":"shape","confidence":1}]}),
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
            s.roles.insert("before/a.png".into(), SetRole::Concept);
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
    let inode = || fs::metadata(&store.path).unwrap().ino();
    let before = inode();
    assert_eq!(store.reconcile(&first.repo, None).unwrap(), 0);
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
    assert_eq!(store.reconcile(&first.repo, None).unwrap(), 0);
    assert_eq!(inode(), filled);
    assert_eq!(store.read().unwrap().0, rev);
    fs::rename(root.join("before"), root.join("after")).unwrap();
    let next = scan(root);
    assert_eq!(store.reconcile(&next.repo, Some(&first.repo)).unwrap(), 3);
    let (_, c) = store.read().unwrap();
    let set = &c.sets[&id];
    assert_eq!(set.members, ["after/a.png", "after/b.jpg"]);
    assert_eq!(set.cover.as_deref(), Some("after/b.jpg"));
    assert_eq!(set.roles.len(), 1);
    assert_eq!(set.roles["after/a.png"], SetRole::Concept);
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
    assert_eq!(store.reconcile(&i.repo, Some(&old.repo)).unwrap(), 0);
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
    // Even before the watcher publishes a new generation, acceptance checks the live bytes.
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
