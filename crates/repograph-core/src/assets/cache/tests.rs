use super::*;
use crate::{
    api::{AssetStatus, EffectiveStatus, SetCreateInput},
    assets,
    catalog::CatalogStore,
    config::Settings,
    refs::extracted::{Contribution, Contributions, Origin},
    scan::ContentHash,
};
use serde_json::{Value, json, to_value};
use std::{collections::BTreeMap, fs, path::Path};

const CONFIG: &str = "use=['visual-assets']\n[scan]\ngitignore=false\nnoise_dirs=['scratch']\n[taxonomy]\nassets=[{id='blue',label='Blue'},{id='red',label='Red'}]\nrules=[{scope='assets',glob='a.glb',category='blue'}]\n";

fn scan(root: &Path) -> Index {
    Index::build(root.into(), Settings::load(root, None).unwrap()).unwrap()
}
fn paths(page: &AssetPage<'_>) -> Vec<String> {
    page.items.iter().map(|item| item.path.to_owned()).collect()
}

#[test]
fn projections_reuse_the_filtered_order_and_preserve_set_views() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    fs::write(root.join("repograph.toml"), CONFIG).unwrap();
    fs::write(root.join("a.glb"), "first model").unwrap();
    fs::write(root.join("f.glb"), "second model").unwrap();
    fs::write(root.join("ref.md"), "[asset](e.png)").unwrap();
    for (path, w, h) in [("b.png", 4, 2), ("c.png", 2, 3), ("d.png", 3, 4), ("e.png", 6, 2)] {
        image::RgbImage::new(w, h).save(root.join(path)).unwrap();
    }
    let i = scan(root);
    let h = HygieneView::default();
    let mut c = CatalogFile::default();
    let mut make_set = |title: &str, paths: &[&str], cover: &str| {
        let set = crate::sets::create(&i.repo, &mut c, &SetCreateInput {
            title: title.into(), category: None, paths: paths.iter().map(|p| (*p).into()).collect(),
        }).unwrap().item;
        c.sets.get_mut(&set).unwrap().cover = Some(cover.into());
        set
    };
    let first_set = make_set("First", &["a.glb", "b.png", "d.png"], "a.glb");
    make_set("Second", &["f.glb", "e.png"], "f.glb");
    let q = AssetQuery { kind: Some("image"), collapse: true, limit: 1, ..Default::default() };
    let cache = PageCache::default();
    let assert_parity = |q: &AssetQuery<'_>| -> Value {
        let actual = to_value(cache.page(&i, &h, &c, "sets", q).unwrap()).unwrap();
        assert_eq!(actual, to_value(assets::page(&i, &h, &c, q).unwrap()).unwrap());
        actual
    };
    let first = assert_parity(&q);
    assert_eq!(first["items"][0]["path"], "b.png");
    assert_eq!(first["items"][0]["set"]["previews"], json!(["d.png"]));
    assert_eq!(first["items"][0]["set"]["matching_members"], json!(["b.png", "d.png"]));
    assert_eq!(first["items"][0]["set"]["matching_size"], 2);
    let ordered = cache.ordered(&i, &h, &c, "sets", &q).unwrap();
    let project = AssetQuery {
        offset: 1, limit: 2, layout: true, path_at: Some("c.png"), set_at: Some(&first_set), ..q
    };
    let second = assert_parity(&project);
    assert_eq!(second["items"][0]["path"], "e.png");
    assert_eq!(second["items"][1]["path"], "c.png");
    assert_eq!(second["layout"], json!([500, 333, 1500]));
    assert_eq!(second["layout_width"], json!([4, 6, 2]));
    assert_eq!(second["position"], 0);
    assert_eq!(second["next_set"], 1);
    assert!(Arc::ptr_eq(&ordered, &cache.ordered(&i, &h, &c, "sets", &project).unwrap()));
    assert_eq!(cache.0.lock().unwrap().queries.len(), 1);
    let path_at = assert_parity(&AssetQuery { set_at: None, ..project });
    assert_eq!(path_at["position"], 2);
    assert!(path_at.get("next_set").is_none());
    let uncollapsed = assert_parity(&AssetQuery { collapse: false, limit: usize::MAX, ..q });
    assert_eq!(uncollapsed["items"][2]["path"], "d.png");
    assert_eq!(uncollapsed["items"][2]["set"]["kinds"], json!(["image", "model"]));
    assert!(uncollapsed["items"][2]["set"].get("matching_members").is_none());
    let complete_set = assert_parity(&AssetQuery { kind: None, ..q });
    assert_eq!(complete_set["items"][0]["path"], "a.glb");
    assert_eq!(complete_set["items"][0]["set"]["previews"], json!(["b.png", "d.png"]));
    for sort in ["path", "-path", "size", "-size", "mtime", "-mtime", "inbound", "-inbound"] {
        let q = AssetQuery { sort: Some(sort), ..project };
        let second = assert_parity(&q);
        assert!(second["items"][0]["set"].is_object());
        assert_eq!(second["items"][1]["path"], "c.png");
        assert_parity(&AssetQuery { offset: usize::MAX, ..q });
    }
    assert!(cache.page(&i, &h, &c, "sets", &AssetQuery { sort: Some("--size"), ..q }).is_err());
}

#[test]
fn every_filter_and_sort_is_part_of_the_key() {
    let q = AssetQuery::default();
    for changed in [
        AssetQuery { kind: Some("image"), ..q },
        AssetQuery { zone: Some("_unzoned"), ..q },
        AssetQuery { status: Some("approved"), ..q },
        AssetQuery { category: Some("blue"), ..q },
        AssetQuery { descendants: false, ..q },
        AssetQuery { suggested: true, ..q },
        AssetQuery { collapse: true, ..q },
        AssetQuery { suggestion: Some("blue"), ..q },
        AssetQuery { tag: Some("review"), ..q },
        AssetQuery { reference: Some("duplicate"), ..q },
        AssetQuery { cleanup: Some("any"), ..q },
        AssetQuery { text: Some("target"), ..q },
        AssetQuery { sort: Some("-inbound"), ..q },
        AssetQuery { include_noise: false, ..q },
        AssetQuery { orphan_class: Some(OrphanClass::Silent), ..q },
        AssetQuery { orphan_class: Some(OrphanClass::Indirect), ..q },
    ] {
        assert!(Key::from(&q) != Key::from(&changed));
    }
}

#[test]
fn catalog_config_refs_scan_and_project_changes_invalidate_order() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    let external = tempfile::tempdir().unwrap();
    fs::write(root.join("repograph.toml"), CONFIG).unwrap();
    fs::write(root.join("a.glb"), "alpha").unwrap();
    fs::write(root.join("b.glb"), "beta").unwrap();
    fs::write(root.join("src.js"), "").unwrap();
    let i = scan(root);
    let h = HygieneView::default();
    let store = CatalogStore::new(root, &i.repo.settings.config.scan, Some(&external.path().join("catalog.json"))).unwrap();
    let (revision, c) = store.read().unwrap();
    let cache = PageCache::default();
    let tagged = AssetQuery { tag: Some("review"), ..Default::default() };
    assert_eq!(cache.page(&i, &h, &c, &revision, &tagged).unwrap().total, 0);
    store.update(Some(&revision), |c| {
        c.assets.entry("a.glb".into()).or_default().tags.push("review".into());
        Ok(())
    }).unwrap();
    let (new_revision, c) = store.read().unwrap();
    assert_ne!(new_revision, revision);
    assert_eq!(paths(&cache.page(&i, &h, &c, &new_revision, &tagged).unwrap()), ["a.glb"]);
    let blue = AssetQuery { category: Some("blue"), ..Default::default() };
    assert_eq!(paths(&cache.page(&i, &h, &c, &new_revision, &blue).unwrap()), ["a.glb"]);
    let edited = i.edited_config(&CONFIG.replace("category='blue'", "category='red'")).unwrap().unwrap();
    assert!(Arc::ptr_eq(&i.refs, &edited.refs));
    assert!(std::ptr::eq(&i.repo.files, &edited.repo.files));
    assert_eq!(cache.page(&edited, &h, &c, &new_revision, &blue).unwrap().total, 0);
    let referenced = AssetQuery { reference: Some("referenced"), sort: Some("-inbound"), ..Default::default() };
    assert_eq!(paths(&cache.page(&edited, &h, &c, &new_revision, &referenced).unwrap()), ["a.glb"]);
    let plugin = Contribution {
        origin: Arc::new(Origin { plugin_id: "fixture".into(), revision: "1".into() }),
        files: BTreeMap::from([("src.js".into(), serde_json::from_value(json!({
            "facets": {}, "refs": [{"kind": "uses", "target": "b.glb", "line": 1}]
        })).unwrap())]),
    };
    let extracted = edited.with_contributions(Contributions::from([("fixture".into(), Arc::new(plugin))]));
    assert!(Arc::ptr_eq(&edited.repo, &extracted.repo));
    assert_eq!(paths(&cache.page(&extracted, &h, &c, &new_revision, &referenced).unwrap()), ["a.glb", "b.glb"]);
    let all = AssetQuery::default();
    assert_eq!(paths(&cache.page(&extracted, &h, &c, &new_revision, &all).unwrap()), ["a.glb", "b.glb"]);
    fs::remove_file(root.join("a.glb")).unwrap();
    fs::write(root.join("z.glb"), "zed").unwrap();
    let rescanned = Index::build_with_previous(root.into(), Settings::load(root, None).unwrap(), Some(&extracted)).unwrap();
    assert_eq!(paths(&cache.page(&rescanned, &h, &c, &new_revision, &all).unwrap()), ["b.glb", "z.glb"]);
    let previous_repo = Arc::downgrade(&rescanned.repo);
    let previous_refs = Arc::downgrade(&rescanned.refs);
    drop(rescanned);
    assert!(previous_repo.upgrade().is_none());
    assert!(previous_refs.upgrade().is_none());
    let other = tempfile::tempdir().unwrap();
    fs::write(other.path().join("other.glb"), "other project").unwrap();
    let i = scan(other.path());
    assert_eq!(paths(&cache.page(&i, &h, &c, &new_revision, &all).unwrap()), ["other.glb"]);
}

#[test]
fn eviction_bounds_retained_queries_and_bytes() {
    let d = tempfile::tempdir().unwrap();
    fs::write(d.path().join("a.glb"), "media").unwrap();
    let i = scan(d.path());
    let h = HygieneView::default();
    let c = CatalogFile::default();
    let cache = PageCache::default();
    let queries = (0..=MAX_ENTRIES).map(|n| n.to_string()).collect::<Vec<_>>();
    let ordered = |s| cache.ordered(&i, &h, &c, "empty", &AssetQuery { text: Some(s), ..Default::default() }).unwrap();
    let touched = ordered(&queries[0]);
    let cold = ordered(&queries[1]);
    for key in &queries[2..MAX_ENTRIES] { ordered(key); }
    assert!(Arc::ptr_eq(&touched, &ordered(&queries[0])));
    ordered(&queries[MAX_ENTRIES]);
    assert!(Arc::ptr_eq(&touched, &ordered(&queries[0])));
    assert!(!Arc::ptr_eq(&cold, &ordered(&queries[1])));
    assert_eq!(cache.0.lock().unwrap().queries.len(), MAX_ENTRIES);
    let mut small = State::default();
    let key = |text| Key::from(&AssetQuery { text: Some(text), ..Default::default() });
    small.insert(key("first"), touched.clone(), MAX_BYTES / 2);
    small.insert(key("second"), touched.clone(), MAX_BYTES / 2 + 1);
    assert!(small.hit(key("first")).is_none());
    assert!(small.hit(key("second")).is_some());
    small.insert(key("oversized"), touched, MAX_BYTES + 1);
    assert!(small.hit(key("oversized")).is_none());
    assert_eq!(small.bytes, MAX_BYTES / 2 + 1);
}

#[test]
fn missing_indexed_hash_does_not_freeze_a_status_filter() {
    let d = tempfile::tempdir().unwrap();
    let path = d.path().join("a.glb");
    fs::write(&path, "new").unwrap();
    let i = scan(d.path());
    fs::remove_file(path).unwrap();
    let file = i.repo.file("a.glb").unwrap();
    let mut c = CatalogFile::default();
    let meta = c.assets.entry("a.glb".into()).or_default();
    meta.status = EffectiveStatus::Status(AssetStatus::Approved);
    meta.status_sha256 = Some(ContentHash::of(b"old"));
    let h = HygieneView::default();
    let cache = PageCache::default();
    let q = AssetQuery { status: Some("approved"), ..Default::default() };
    assert_eq!(cache.page(&i, &h, &c, "review", &q).unwrap().total, 1);
    assert!(cache.0.lock().unwrap().queries.is_empty());
    file.sha256.set(ContentHash::of(b"new")).unwrap();
    assert_eq!(cache.page(&i, &h, &c, "review", &q).unwrap().total, 0);
    assert_eq!(cache.0.lock().unwrap().queries.len(), 1);
}
