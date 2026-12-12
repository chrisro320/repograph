use repograph_core::{
    api::*,
    assets::{self, AssetQuery},
    catalog::{
        CatalogStore,
        suggestions::{self, Decision, Filter},
    },
    classify, cleanup,
    config::Settings,
    hygiene::HygieneView,
    index::Index,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{fs, path::Path};
const CFG: &str = r#"
[zones.lab]
paths=['lab']
role='production'
[zones.scratch]
paths=['scratch']
role='ephemeral'
[taxonomy]
max_leaf=1
assets=[{id='art',label='Art'},{id='art/icon',label='Icons'},{id='artist',label='Artists'}]
docs=[{id='spec',label='Specifications'},{id='spec/world',label='World'}]
tags=[{id='round',label='Round'},{id='flat',label='Flat'}]
rules=[{scope='assets',glob='lab/**',category='art'},{scope='assets',glob='lab/icons/**',category='art/icon'},{scope='assets',glob='lab/icons/**',category='artist'}]
[[review.fields]]
id='legal'
label='Legal hold'
type='text'
protects=true
[[review.fields]]
id='ready'
label='Ready'
type='bool'
"#;
fn put(dir: &Path, p: &str, s: &str) {
    let p = dir.join(p);
    fs::create_dir_all(p.parent().unwrap()).unwrap();
    fs::write(p, s).unwrap();
}
fn sha256(text: &str) -> String {
    hex::encode(Sha256::digest(text))
}
fn index(d: &Path) -> Index {
    Index::build(d.into(), Settings::load(d, None).unwrap()).unwrap()
}
#[test]
fn gallery_and_classification_use_direct_non_process_sources_only() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    put(root, "repograph.toml", CFG);
    put(root, "art/a.png", "a");
    put(root, "art/b.png", "b");
    put(root, "guide.md", "[art](art/)\n[again](art/)\n[b](art/b.png)");
    put(root, "scratch/tmp.md", "[a](../art/a.png)\n[b](../art/b.png)");
    let i = index(root);
    let h = HygieneView::default();
    let c = CatalogFile::default();
    let page = |reference| assets::page(&i, &h, &c, &AssetQuery {
        reference, sort: Some("-inbound"), limit: 5, ..Default::default()
    }).unwrap().items.into_iter().map(|item| (item.path.to_string(), item.inbound)).collect::<Vec<_>>();
    assert_eq!(page(None), [("art/b.png".into(), 1), ("art/a.png".into(), 0)]);
    assert_eq!(page(Some("referenced")), [("art/b.png".into(), 1)]);
    assert_eq!(page(Some("orphan")), [("art/a.png".into(), 0)]);
    let detail = assets::detail(&i, &h, &c, "art/a.png", None).unwrap();
    assert_eq!(detail.refs.len(), 3);
    assert!(detail.refs.iter().any(|r| r.how == RefMatch::Exact && r.source == RefSource::Ephemeral));
    let batch = serde_json::to_value(classify::pending(&i, &c, Scope::Assets, &[], 0, 5).unwrap()).unwrap();
    assert_eq!(batch["items"][0]["inbound"], json!([]));
    assert_eq!(batch["items"][1]["inbound"], json!([{"from":"guide.md","line":3,"match":"exact","text":"[b](art/b.png)"}]));
}

#[test]
fn scoped_coverage_subtree_and_tag_filters_exclude_noise_and_count_only_effective_leaves() {
    let d = tempfile::tempdir().unwrap();
    let r = d.path();
    put(r, "repograph.toml", CFG);
    for p in [
        "lab/icons/a.png",
        "lab/icons/b.png",
        "lab/d.png",
        "plain.png",
        "unknown.png",
        "third.png",
        "scratch/x.png",
        "story.md",
    ] {
        put(r, p, "");
    }
    let i = index(r);
    let mut c = CatalogFile::default();
    let pending = |roles: &[ZoneRole]| {
        classify::pending(&i, &c, Scope::Assets, roles, 0, 10)
            .unwrap()
            .items
            .into_iter()
            .map(|item| item.path)
            .collect::<Vec<_>>()
    };
    assert_eq!(
        pending(&[]),
        ["plain.png", "third.png", "unknown.png"]
    );
    assert!(pending(&[ZoneRole::Production]).is_empty());
    assert!(pending(&[ZoneRole::Ephemeral]).is_empty());
    let h = HygieneView::default();
    let update = |c: &mut CatalogFile, path, v| {
        let patch = serde_json::from_value(v).unwrap();
        cleanup::patch_one(&i.repo, &i.refs, c, path, &patch).unwrap();
    };
    update(
        &mut c,
        "lab/icons/a.png",
        json!({"tags":["round","flat","round"]}),
    );
    update(&mut c, "lab/icons/b.png", json!({"tags":["round"]}));
    update(
        &mut c,
        "scratch/x.png",
        json!({"category":"art/icon","tags":["round"]}),
    );
    update(&mut c, "third.png", json!({"category":"artist"}));
    c.assets.insert(
        "unknown.png".into(),
        AssetMeta {
            category: Some("removed".into()),
            category_source: Some(CatalogSource::Agent),
            ..Default::default()
        },
    );
    let input = serde_json::from_value(json!({"items":[{
        "path":"plain.png","sha256":sha256(""),"category":"art/icon","needs_vision":true,
        "confidence":0.4,"reason":"shape"
    }]})).unwrap();
    suggestions::submit(&i.repo, &mut c, &input, "test").unwrap();
    let t = i.taxonomy(&c);
    assert_eq!(
        serde_json::to_value(&t.counts.assets).unwrap(),
        json!({"total":6,"human":1,"agent":1,"set":0,"rule":3,"none":1,"suggested":1,"suggested_sets":1,"needs_vision":1,"disputed":0,"unjudged":0})
    );
    assert_eq!(
        (
            t.assets[0].count,
            t.assets[0].suggested,
            t.assets[0].oversized
        ),
        (3, 1, false)
    );
    assert_eq!(t.assets[0].children[0].count, 2);
    assert!(t.assets[0].children[0].oversized);
    assert_eq!((t.tags[0].count, t.tags[1].count), (2, 1));
    assert_eq!(
        t.status().oversized.into_iter().collect::<Vec<_>>(),
        ["art/icon"]
    );
    let filter = |category, tag, suggested| {
        assets::page(
            &i,
            &h,
            &c,
            &AssetQuery {
                category,
                tag,
                suggested,
                include_noise: false,
                ..Default::default()
            },
        )
        .unwrap()
        .items
        .into_iter()
        .map(|v| v.path)
        .collect::<Vec<_>>()
    };
    assert_eq!(
        filter(Some("art"), None, false),
        ["lab/d.png", "lab/icons/a.png", "lab/icons/b.png"]
    );
    assert_eq!(
        filter(Some("art"), Some("round,flat"), false),
        ["lab/icons/a.png"]
    );
    assert!(filter(Some("art"), None, true).is_empty());
    assert_eq!(filter(Some("_none"), None, true), ["plain.png"]);
    let u = assets::detail(&i, &h, &c, "unknown.png", None)
        .unwrap()
        .item
        .classification;
    assert!(u.category_unknown);
    assert_eq!(u.category, Some("removed"));
}
#[test]
fn submit_validates_each_item_and_review_is_one_transaction_with_human_precedence() {
    let d = tempfile::tempdir().unwrap();
    let r = d.path();
    put(r, "repograph.toml", CFG);
    put(r, "lab/a.png", "");
    put(r, "world.md", "# World\n## Setting\nmap");
    put(r, "scratch/note.md", "");
    put(r, "misc.txt", "");
    let i = index(r);
    let store = CatalogStore::new(r, &i.repo.settings.config.scan, None).unwrap();
    let asset_hash = sha256("");
    let doc_hash = sha256("# World\n## Setting\nmap");
    let mut rows = vec![
        json!({"path":"lab/a.png","sha256":asset_hash,"category":"art/icon","tags":["flat"],"reason":"UI icon","confidence":1}),
        json!({"path":"world.md","sha256":doc_hash,"category":"spec/world","maturity":"discussing","reason":"draft text","confidence":0.7}),
    ];
    for v in [
        json!({"path":"missing"}),
        json!({"path":"misc.txt"}),
        json!({"path":"lab/a.png","category":"spec"}),
        json!({"path":"world.md","maturity":"bad-value"}),
        json!({"path":"world.md","tags":["flat"]}),
        json!({"path":"lab/a.png","maturity":"settled"}),
        json!({"path":"lab/a.png","tags":["outside"]}),
        json!({"path":"lab/a.png","confidence":1.5}),
        json!({"path":"lab/a.png","reason":" "}),
    ] {
        let hash = if v["path"] == "world.md" { &doc_hash } else { &asset_hash };
        let mut p = json!({"sha256":hash,"reason":"reason","confidence":0.5});
        p.as_object_mut()
            .unwrap()
            .extend(v.as_object().unwrap().clone());
        rows.push(p);
    }
    let input = serde_json::from_value(json!({"items":rows})).unwrap();
    let b = classify::pending(&i, &CatalogFile::default(), Scope::Docs, &[], 0, 5).unwrap();
    let paths: Vec<_> = b.items.iter().map(|item| item.path).collect();
    assert_eq!(
        (paths, b.remaining),
        (vec!["scratch/note.md", "world.md"], 0)
    );
    let (rev, s) = store
        .patch(None, |c| suggestions::submit(&i.repo, c, &input, "agent A"))
        .unwrap();
    assert_eq!((s.written, s.rejected.len()), (2, 9));
    let (_, c) = store.read().unwrap();
    let m = &c.assets["lab/a.png"];
    assert_eq!(m.status, EffectiveStatus::Unreviewed);
    assert!(m.category.is_none());
    assert_eq!(m.suggestion.as_ref().unwrap().by, "agent A");
    assert!(
        classify::pending(&i, &c, Scope::Assets, &[], 0, 5)
            .unwrap()
            .items
            .is_empty()
    );
    assert!(c.docs["world.md"].maturity.is_none());
    let p =
        serde_json::from_value(json!({"category":"art","fields":{"legal":"review","ready":true}}))
            .unwrap();
    store
        .patch(Some(&rev), |c| {
            cleanup::patch_one(&i.repo, &i.refs, c, "lab/a.png", &p).map(|e| e.map(|_| ()))
        })
        .unwrap();
    let (_, c) = store.read().unwrap();
    let m = &c.assets["lab/a.png"];
    assert_eq!(m.category_source, Some(CatalogSource::Human));
    assert!(m.suggestion.is_some());
    let paths = [
        "lab/a.png".into(),
        "./lab/a.png".into(),
        "world.md".into(),
        "absent.md".into(),
    ];
    let (rev, out) = store
        .patch(None, |c| {
            suggestions::review(
                &i.repo,
                c,
                Some(&paths),
                Decision::Accept,
                &Filter::default(),
            )
        })
        .unwrap();
    assert_eq!(
        serde_json::to_value(out).unwrap(),
        json!({"accepted":["lab/a.png","world.md"],"skipped":[{"path":"absent.md","reason":"not_found"}]})
    );
    let (_, c) = store.read().unwrap();
    assert_eq!(
        c.assets["lab/a.png"].category_source,
        Some(CatalogSource::Agent)
    );
    assert_eq!(c.assets["lab/a.png"].tags, ["flat"]);
    assert_eq!(c.docs["world.md"].maturity, Some(Maturity::Discussing));
    assert_eq!(
        c.docs["world.md"].maturity_source,
        Some(CatalogSource::Agent)
    );
    let (same, _) = store
        .patch(Some(&rev), |c| {
            suggestions::review(
                &i.repo,
                c,
                Some(&paths),
                Decision::Accept,
                &Filter::default(),
            )
        })
        .unwrap();
    assert_eq!(same, rev);
    let doc =
        serde_json::from_value(json!({"category":"spec/world","maturity":null,"note":"note"}))
            .unwrap();
    store
        .patch(Some(&rev), |c| {
            c.patch_doc(&i.repo, "world.md", &doc)
                .map(|e| e.map(|_| ()))
        })
        .unwrap();
    let (_, c) = store.read().unwrap();
    let m = &c.docs["world.md"];
    assert_eq!(m.category_source, Some(CatalogSource::Human));
    assert!(m.maturity.is_none() && m.maturity_source.is_none());
    assert_eq!(
        fs::read_to_string(r.join("world.md")).unwrap(),
        "# World\n## Setting\nmap"
    );
    assert_eq!(
        classify::pending(&i, &c, Scope::Docs, &[], 0, 5)
            .unwrap()
            .items
            .len(),
        2
    );
    let p = serde_json::from_value(json!({"fields":{"legal":null}})).unwrap();
    store
        .patch(None, |c| {
            cleanup::patch_one(&i.repo, &i.refs, c, "lab/a.png", &p).map(|e| e.map(|_| ()))
        })
        .unwrap();
    assert_eq!(store.read().unwrap().1.assets["lab/a.png"].fields.len(), 1);
    let bad = serde_json::from_value(json!({"fields":{"ready":"yes"}})).unwrap();
    assert!(
        store
            .patch(None, |c| cleanup::patch_one(
                &i.repo,
                &i.refs,
                c,
                "lab/a.png",
                &bad
            )
            .map(|e| e.map(|_| ())))
            .is_err()
    );
    store
        .patch(None, |c| suggestions::submit(&i.repo, c, &input, "agent B"))
        .unwrap();
    let p = serde_json::from_value(json!({"category":"art/icon"})).unwrap();
    store
        .patch(None, |c| {
            cleanup::patch_one(&i.repo, &i.refs, c, "lab/a.png", &p).map(|e| e.map(|_| ()))
        })
        .unwrap();
    assert!(
        store.read().unwrap().1.assets["lab/a.png"]
            .suggestion
            .is_none()
    );
    put(r, "repograph.toml", "");
    let j = index(r);
    let (rev, out) = store
        .patch(None, |c| {
            suggestions::review(&j.repo, c, None, Decision::Accept, &Filter::default())
        })
        .unwrap();
    assert_eq!(
        serde_json::to_value(out).unwrap()["skipped"][0]["reason"],
        "unknown_category"
    );
    let (_, out) = store
        .patch(Some(&rev), |c| {
            suggestions::review(&j.repo, c, None, Decision::Dismiss, &Filter::default())
        })
        .unwrap();
    assert_eq!(
        serde_json::to_value(out).unwrap()["dismissed"],
        json!(["world.md"])
    );
    assert!(
        store.read().unwrap().1.docs["world.md"]
            .suggestion
            .is_none()
    );
}
#[test]
fn old_catalog_is_refused_before_decoding_entries_and_catalog_keys_are_sorted() {
    let d = tempfile::tempdir().unwrap();
    let r = d.path();
    let store = CatalogStore::new(r, &Default::default(), Some(&r.join("catalog.json"))).unwrap();
    let old = r#"{"version":1,"assets":{"a.png":{"old":true}}}"#;
    fs::write(&store.path, old).unwrap();
    let e = store.update(None, |_| Ok(())).unwrap_err();
    assert!(e.to_string().contains("unsupported catalog version 1"));
    assert_eq!(fs::read_to_string(&store.path).unwrap(), old);
    fs::remove_file(&store.path).unwrap();
    store
        .update(None, |c| {
            for p in ["z.md", "a.md"] {
                c.docs.insert(
                    p.into(),
                    DocMeta {
                        updated_at: "2026-01-01T00:00:00Z".into(),
                        ..Default::default()
                    },
                );
            }
            Ok(())
        })
        .unwrap();
    let saved = fs::read_to_string(&store.path).unwrap();
    let mut v: Value = serde_json::from_str(&saved).unwrap();
    v.sort_all_objects();
    assert_eq!(
        saved,
        format!("{}\n", serde_json::to_string_pretty(&v).unwrap())
    );
    let rev = store.read().unwrap().0;
    assert_eq!(store.update(None, |_| Ok(())).unwrap().0, rev);
}

#[test]
fn second_opinion_preserves_evidence_checks_content_and_version_and_undoes_the_batch() {
    let d = tempfile::tempdir().unwrap();
    let r = d.path();
    let paths = ["agree.png", "differ.png", "low.png", "changed.png", "revised.png"];
    put(r, "repograph.toml", CFG);
    for path in paths { put(r, path, "original"); }
    let i = index(r);
    let store = CatalogStore::new(r, &i.repo.settings.config.scan, None).unwrap().with_history(
        std::sync::Arc::new(repograph_core::catalog::UndoHistory::new(r, None).unwrap()));
    let hash = sha256("original");
    let proposals = paths.map(|path| json!({"path":path,"sha256":hash,"category":"art",
        "tags":["flat"],"reason":"first reason","confidence":0.71}));
    let submission = serde_json::from_value(json!({"items":proposals})).unwrap();
    let first = suggestions::submit_batch(&store, None, &i.repo, &submission, "first author").unwrap();
    let before = fs::read(&store.path).unwrap();
    let snapshot = store.read().unwrap().1;
    put(r, "changed.png", "replacement");
    let rows = paths.map(|path| {
        let at = &snapshot.assets[path].suggestion.as_ref().unwrap().at;
        serde_json::from_value(json!({"path":path, "sha256":hash, "suggested":"art",
            "suggestion_at":if path == "revised.png" { "different version" } else { at },
            "category":if path == "differ.png" { "artist" } else { "art" },
            "reason":"second reason","provider":"local","model":"second","judged_at":"2026-12-05T11:09:12Z",
            "confidence":if path == "low.png" { 0.4 } else { 0.8 }})).unwrap()
    });
    let result = suggestions::judge_batch(&store, &first.revision, &i.repo, &rows, 0.8).unwrap();
    assert_eq!(result.report.written, 3);
    assert_eq!(result.report.requeued, ["changed.png"]);
    assert_eq!(result.report.rejected.len(), 1);
    let mut c = store.read().unwrap().1;
    let h = HygieneView::default();
    let detail = |idx: &Index, catalog: &CatalogFile, path| serde_json::to_value(
        assets::detail(idx, &h, catalog, path, None).unwrap()).unwrap();
    let agree = detail(&i, &c, "agree.png");
    assert_eq!(agree["category"], "art");
    assert_eq!(agree["tags"], json!(["flat"]));
    assert!(agree["suggestion"].is_null());
    assert_eq!(agree["meta"]["second_opinion"]["accepted_first"], serde_json::to_value(&snapshot.assets["agree.png"].suggestion).unwrap());
    let differ = detail(&i, &c, "differ.png");
    assert_eq!(differ["suggestion"], serde_json::to_value(&snapshot.assets["differ.png"].suggestion).unwrap());
    assert_eq!(differ["meta"]["second_opinion"]["model"], "second");
    assert_eq!(differ["meta"]["second_opinion"]["confidence"], 0.8);
    assert_eq!(differ["disagreement"], true);
    let list = assets::page(&i, &h, &c, &AssetQuery { suggested:true, ..Default::default() }).unwrap();
    assert!(!list.items.iter().any(|r| r.path == "agree.png"));
    let row = serde_json::to_value(list.items.iter().find(|r| r.path == "differ.png").unwrap()).unwrap();
    assert_eq!(row["disagreement"], true);
    assert!(row.get("second_opinion").is_none() && row.get("meta").is_none());
    let low = detail(&i, &c, "low.png");
    assert!(low["suggestion"].is_object());
    assert_eq!(low["disagreement"], false);
    assert_eq!(low["meta"]["second_opinion"]["confidence"], 0.4);
    c.assets.get_mut("differ.png").unwrap().suggestion.as_mut().unwrap().at = "new version".into();
    let revised = detail(&i, &c, "differ.png");
    assert!(revised["suggestion"].is_object() && revised["meta"].get("second_opinion").is_none());
    assert_eq!(revised["disagreement"], false);
    put(r, "agree.png", "replaced after acceptance");
    assert!(detail(&index(r), &c, "agree.png")["meta"].get("second_opinion").is_none());
    store.undo(None, |_| Ok(())).unwrap();
    assert_eq!(fs::read(&store.path).unwrap(), before);
}

#[test]
fn unjudged_previews_are_bounded_stable_and_use_indexed_metadata() {
    let d = tempfile::tempdir().unwrap();
    let r = d.path();
    put(r, "repograph.toml", "");
    let empty = index(r);
    let c = CatalogFile::default();
    let taxonomy = serde_json::to_value(empty.taxonomy(&c)).unwrap();
    assert_eq!(taxonomy["counts"]["assets"]["unjudged"], 0);
    assert_eq!(taxonomy["counts"]["docs"]["unjudged"], 0);
    assert_eq!(taxonomy["unjudged_previews"], json!({"asset_counts": {}, "assets": [], "docs": []}));

    let assets = [
        ("media/e.png", "image"),
        ("media/c.mp4", "video"),
        ("media/a.png", "image"),
        ("media/a1.png", "image"),
        ("media/a2.png", "image"),
        ("media/a3.png", "image"),
        ("media/a4.png", "image"),
        ("media/d.wav", "audio"),
        ("media/b.glb", "model"),
    ];
    for (path, _) in assets {
        put(r, path, "");
    }
    for (path, text) in [
        ("docs/e.md", "# Fifth\n\nLast paragraph."),
        ("docs/c.md", "# Third\n\nThird paragraph."),
        ("docs/a.md", "# First title\n\nA **bold** introduction."),
        ("docs/d.md", "# Fourth\n\nFourth paragraph."),
        ("docs/b.md", "No heading, but a paragraph."),
    ] {
        put(r, path, text);
    }
    let i = index(r);
    let taxonomy = serde_json::to_value(i.taxonomy(&c)).unwrap();
    assert_eq!(taxonomy["counts"]["assets"]["unjudged"], 9);
    assert_eq!(taxonomy["counts"]["docs"]["unjudged"], 5);
    let previews = &taxonomy["unjudged_previews"];
    assert_eq!(previews["asset_counts"], json!({"image":6,"model":1,"video":1,"audio":1}));
    let expected_assets: Vec<_> = [
        ("media/a.png", "image"),
        ("media/a1.png", "image"),
        ("media/a2.png", "image"),
        ("media/a3.png", "image"),
        ("media/b.glb", "model"),
        ("media/c.mp4", "video"),
        ("media/d.wav", "audio"),
    ]
    .into_iter()
    .map(|(path, kind)| {
        json!({"path":path, "kind":kind, "mtime":timestamp(i.repo.file(path).unwrap().mtime)})
    })
    .collect();
    assert_eq!(previews["assets"], json!(expected_assets));
    assert_eq!(
        previews["docs"],
        json!([
            {"path":"docs/a.md", "title":"First title", "excerpt":"A bold introduction."},
            {"path":"docs/b.md", "title":"b.md", "excerpt":"No heading, but a paragraph."},
            {"path":"docs/c.md", "title":"Third", "excerpt":"Third paragraph."},
            {"path":"docs/d.md", "title":"Fourth", "excerpt":"Fourth paragraph."}
        ])
    );
    let status = serde_json::to_value(i.ticket_status(&c)).unwrap();
    assert!(status.get("unjudged_previews").is_none());
    assert_eq!(status["assets"]["unjudged"], 9);
    assert_eq!(status["docs"]["unjudged"], 5);

    for (path, _) in assets {
        fs::remove_file(r.join(path)).unwrap();
    }
    for path in ["docs/a.md", "docs/b.md", "docs/c.md", "docs/d.md", "docs/e.md"] {
        fs::remove_file(r.join(path)).unwrap();
    }
    assert_eq!(
        serde_json::to_value(i.taxonomy(&c)).unwrap()["unjudged_previews"],
        *previews
    );
}

#[test]
fn unjudged_previews_follow_coverage_eligibility_and_exclude_private_files() {
    let d = tempfile::tempdir().unwrap();
    let r = d.path();
    put(r, "repograph.toml", r#"
[[classification]]
glob='status-only.txt'
scope='docs'
[scan]
noise_files=['noise.png']
exclude=['excluded']
[taxonomy]
assets=[{id='art',label='Art'}]
docs=[{id='spec',label='Spec'}]
rules=[
    {scope='assets',glob='rules/**',category='art'},
    {scope='docs',glob='rules/**',category='spec'},
]
"#);
    for path in [
        "a-unjudged.png", "b-stale.png", "classified/human.png", "classified/agent.png",
        "classified/set.png", "rules/ruled.png", "pending/suggested.png",
        "pending/disputed.png", "noise.png", "excluded/asset.png",
    ] {
        put(r, path, "");
    }
    for path in [
        "a-unjudged.md", "b-stale.md", "classified/human.md", "classified/agent.md",
        "rules/ruled.md", "pending/suggested.md", "pending/disputed.md", "excluded/doc.md",
    ] {
        put(r, path, "# Document\n\nIndexed content.");
    }
    put(r, "status-only.txt", "This is a ticket, not an indexed document.");
    put(r, "private.md", "-----BEGIN PRIVATE KEY-----\nsecret\n");
    put(
        r,
        "private-container.md",
        &format!("-----BEGIN CERTIFICATE-----\n{}\n-----BEGIN PRIVATE KEY-----\nsecret\n", "x".repeat(9000)),
    );
    let i = index(r);
    assert!(i.repo.file("noise.png").unwrap().noise);
    assert!(i.repo.file("excluded/asset.png").is_none());
    assert!(i.repo.file("excluded/doc.md").is_none());
    assert!(i.repo.file("private.md").unwrap().private_key);
    assert!(!i.repo.file("private-container.md").unwrap().private_key);
    assert!(i.docs.get("private-container.md").is_none());

    let mut c = CatalogFile::default();
    for (path, source) in [
        ("classified/human.png", CatalogSource::Human),
        ("classified/agent.png", CatalogSource::Agent),
    ] {
        c.assets.insert(path.into(), AssetMeta {
            category: Some("art".into()),
            category_source: Some(source),
            ..Default::default()
        });
    }
    for (path, source) in [
        ("classified/human.md", CatalogSource::Human),
        ("classified/agent.md", CatalogSource::Agent),
    ] {
        c.docs.insert(path.into(), DocMeta {
            category: Some("spec".into()),
            category_source: Some(source),
            ..Default::default()
        });
    }
    c.sets.insert("confirmed".into(), AssetSet {
        info: SetInfo {
            id: "confirmed".into(),
            title: "Confirmed".into(),
            state: SetState::Confirmed,
            category: Some("art".into()),
            note: String::new(),
            reason: String::new(),
            confidence: None,
            by: "human".into(),
            created_at: String::new(),
            updated_at: String::new(),
        },
        members: vec!["classified/set.png".into()],
        cover: None,
        roles: Default::default(),
    });
    let suggestion = |category: &str, by: &str, hash: Option<String>| -> Suggestion {
        serde_json::from_value(json!({
            "sha256":hash, "category":category, "maturity":null, "tags":[],
            "needs_vision":false, "reason":"review", "confidence":0.9, "by":by, "at":"now"
        })).unwrap()
    };
    for (path, category, by, hash) in [
        ("pending/suggested.png", "art", "agent", None),
        ("pending/disputed.png", "art", "batch:agent", None),
        ("b-stale.png", "art", "agent", Some(sha256("obsolete"))),
    ] {
        c.assets.entry(path.into()).or_default().suggestion = Some(suggestion(category, by, hash));
    }
    for (path, category, by, hash) in [
        ("pending/suggested.md", "spec", "agent", None),
        ("pending/disputed.md", "spec", "batch:agent", None),
        ("b-stale.md", "spec", "agent", Some(sha256("obsolete"))),
    ] {
        c.docs.entry(path.into()).or_default().suggestion = Some(suggestion(category, by, hash));
    }

    let taxonomy = serde_json::to_value(i.taxonomy(&c)).unwrap();
    assert_eq!(
        taxonomy["counts"]["assets"],
        json!({"total":8,"human":1,"agent":1,"set":1,"rule":1,"none":4,
            "suggested":2,"suggested_sets":2,"unjudged":2,"disputed":1,"needs_vision":0})
    );
    assert_eq!(
        taxonomy["counts"]["docs"],
        json!({"total":8,"human":1,"agent":1,"set":0,"rule":1,"none":5,
            "suggested":2,"suggested_sets":2,"unjudged":2,"disputed":1,"needs_vision":0})
    );
    let status = serde_json::to_value(i.ticket_status(&c)).unwrap();
    assert_eq!(status["docs"]["unjudged"], 3);
    assert!(status.get("unjudged_previews").is_none());
    let previews = &taxonomy["unjudged_previews"];
    assert_eq!(previews["asset_counts"], json!({"image":2}));
    assert_eq!(
        previews["assets"],
        json!([
            {"path":"a-unjudged.png","kind":"image","mtime":timestamp(i.repo.file("a-unjudged.png").unwrap().mtime)},
            {"path":"b-stale.png","kind":"image","mtime":timestamp(i.repo.file("b-stale.png").unwrap().mtime)}
        ])
    );
    assert_eq!(
        previews["docs"],
        json!([
            {"path":"a-unjudged.md","title":"Document","excerpt":"Indexed content."},
            {"path":"b-stale.md","title":"Document","excerpt":"Indexed content."}
        ])
    );
    assert_eq!(
        serde_json::to_value(i.taxonomy(&c)).unwrap()["unjudged_previews"],
        *previews
    );
}
