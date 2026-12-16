use repograph_core::{
    api::*,
    assets::{self, AssetQuery},
    catalog::CatalogStore,
    classify,
    config::Settings,
    hygiene::HygieneView,
    index::Index,
    sets,
};
use serde::{Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{fs, path::Path};

fn input<T: DeserializeOwned>(value: Value) -> T {
    serde_json::from_value(value).unwrap()
}
fn payload(value: impl Serialize) -> Value {
    serde_json::to_value(value).unwrap()
}
fn put(dir: &Path, path: &str, text: &str) {
    let p = dir.join(path);
    fs::create_dir_all(p.parent().unwrap()).unwrap();
    fs::write(p, text).unwrap();
}
fn fixture(paths: &[&str]) -> (tempfile::TempDir, Index, CatalogStore) {
    let dir = tempfile::tempdir().unwrap();
    put(
        dir.path(),
        "repograph.toml",
        "use=['visual-assets']\n[scan]\ngitignore=false\n[zones.lab]\npaths=['lab']\nrole='experiment'\n[taxonomy]\nassets=[{id='art',label='Art'},{id='art/a',label='A'},{id='art/b',label='B'},{id='misc',label='Other'}]\nrules=[{scope='assets',glob='lab/**',category='misc'}]",
    );
    for path in paths {
        put(dir.path(), path, "");
    }
    let i = Index::build(dir.path().into(), Settings::load(dir.path(), None).unwrap()).unwrap();
    let store = CatalogStore::new(
        dir.path(),
        &i.repo.settings.config.scan,
        Some(&dir.path().join("catalog.json")),
    )
    .unwrap();
    (dir, i, store)
}
fn proposal(paths: &[&str], category: &str) -> Value {
    json!({"title":"One subject","paths":paths,"category":category,"reason":"same subject","confidence":0.9})
}
fn suggestion(category: &str) -> Suggestion {
    input(
        json!({"category":category,"maturity":null,"tags":[],"needs_vision":false,"reason":"subject","confidence":0.8,"by":"agent","at":"now"}),
    )
}

#[test]
fn migration_backs_up_v2_only_on_change_and_refuses_unknown_versions() {
    let (dir, i, s) = fixture(&["a.png", "b.glb"]);
    let backup = dir.path().join("catalog.json.v2-backup.json");
    let original = "{ \"version\":2, \"assets\":{}, \"docs\":{}, \"planned\":[] }\n";
    fs::write(&s.path, original).unwrap();
    let (rev, c) = s.read().unwrap();
    assert_eq!(c.version, 3);
    assert!(c.sets.is_empty());
    let (same, result) = s
        .patch(Some(&rev), |c| {
            sets::propose(
                &i.repo,
                c,
                &input(json!({"items":[proposal(&["a.png","gone.png"],"art")]})),
                "bot",
            )
        })
        .unwrap();
    assert_eq!(same, rev);
    assert_eq!(result.written, 0);
    assert!(!backup.exists());
    assert_eq!(fs::read_to_string(&s.path).unwrap(), original);
    let create = |c: &mut CatalogFile| {
        sets::create(
            &i.repo,
            c,
            &input(json!({"title":"A","paths":["a.png","b.glb"]})),
        )
    };
    let (new, _) = s.patch(Some(&rev), create).unwrap();
    assert_ne!(new, rev);
    assert_eq!(fs::read_to_string(&backup).unwrap(), original);
    let disk: Value = serde_json::from_slice(&fs::read(&s.path).unwrap()).unwrap();
    assert_eq!(disk["version"], 3);
    assert_eq!(disk["sets"].as_object().unwrap().len(), 1);
    fs::write(&backup, "existing backup").unwrap();
    fs::write(&s.path, original).unwrap();
    s.patch(None, create).unwrap();
    assert_eq!(fs::read_to_string(&backup).unwrap(), "existing backup");
    for v in [0, 1, 4, 256] {
        let unknown = json!({"version":v}).to_string();
        fs::write(&s.path, &unknown).unwrap();
        assert!(s.patch(None, create).is_err());
        assert_eq!(fs::read_to_string(&s.path).unwrap(), unknown);
    }
}
#[test]
fn every_catalog_writer_enforces_set_invariants() {
    let (_dir, i, s) = fixture(&["a.png", "b.png", "c.png", "d.png"]);
    for (title, paths) in [
        ("first", ["a.png", "b.png"]),
        ("second", ["c.png", "d.png"]),
    ] {
        s.patch(None, |c| {
            sets::create(&i.repo, c, &input(json!({"title":title,"paths":paths})))
        })
        .unwrap();
    }
    let (rev, c) = s.read().unwrap();
    let set = c.sets.values().find(|s| s.info.title == "first").unwrap();
    let id = &set.info.id;
    for n in 0..5 {
        let r = s.update(Some(&rev), |c| {
            let set = c.sets.get_mut(id).unwrap();
            match n {
                0 => set.members.clear(),
                1 => set.members.push("a.png".into()),
                2 => set.members.push("c.png".into()),
                3 => set.cover = Some("d.png".into()),
                _ => {
                    set.roles.insert("d.png".into(), "render".into());
                }
            };
            Ok(())
        });
        assert!(r.is_err());
        assert_eq!(s.read().unwrap().0, rev);
    }
}
#[test]
fn collapse_uses_the_matching_member_then_sorts_and_pages_resolved_covers() {
    let (_dir, i, s) = fixture(&[
        "lab/a.glb",
        "lab/z-concept.png",
        "lab/m-ref.png",
        "lab/b.png",
        "lab/n.png",
    ]);
    let h = HygieneView::default();
    let paths = ["lab/a.glb", "lab/z-concept.png", "lab/m-ref.png"];
    let (_, result) = s
        .patch(None, |c| {
            sets::propose(
                &i.repo,
                c,
                &input(json!({"items":[proposal(&paths,"art/a")]})),
                "bot",
            )
        })
        .unwrap();
    assert_eq!(result.written, 1);
    let (rev, mut c) = s.read().unwrap();
    let id = c.sets.keys().next().unwrap().clone();
    let page = |c: &CatalogFile, q: AssetQuery| payload(assets::page(&i, &h, c, &q).unwrap());
    let queue = || AssetQuery {
        collapse: true,
        suggested: true,
        ..Default::default()
    };
    assert_eq!(page(&c, queue())["items"][0]["path"], paths[1]);
    assert_eq!(
        page(
            &c,
            AssetQuery {
                suggested: true,
                ..Default::default()
            }
        )["total"],
        0
    );
    let paged = page(
        &c,
        AssetQuery {
            collapse: true,
            offset: 1,
            limit: 1,
            ..Default::default()
        },
    );
    assert_eq!(paged["total"], 3);
    assert_eq!(paged["items"][0]["path"], "lab/b.png");
    let filtered = page(
        &c,
        AssetQuery {
            collapse: true,
            kind: Some("model"),
            category: Some("misc"),
            ..Default::default()
        },
    );
    assert_eq!(filtered["total"], 1);
    assert_eq!(filtered["items"][0]["path"], paths[0]);
    assert_eq!(filtered["items"][0]["set"]["kinds"], json!(["model"]));
    assert_eq!(filtered["items"][0]["set"]["matching_size"], 1);
    assert_eq!(filtered["items"][0]["set"]["matching_members"], json!([paths[0]]));
    assert_eq!(filtered["items"][0]["set"]["role"], "model");
    assert_eq!(filtered["items"][0]["category_source"], "rule");
    for (path, category) in [
        (paths[0], "art/a"),
        (paths[1], "art/b"),
        (paths[2], "art/b"),
    ] {
        c.assets.entry(path.into()).or_default().suggestion = Some(suggestion(category));
    }
    let m = c.assets.get_mut(paths[2]).unwrap();
    m.category = Some("misc".into());
    m.category_source = Some(CatalogSource::Human);
    let tree = i.taxonomy(&c);
    assert_eq!(tree.assets[0].suggested, 1);
    assert_eq!(
        tree.assets[0]
            .children
            .iter()
            .map(|n| n.suggested)
            .collect::<Vec<_>>(),
        [1, 0]
    );
    assert_eq!(tree.counts.assets.suggested, 3);
    for (target, count) in [("art", 1), ("art/a", 1), ("art/b", 0)] {
        assert_eq!(
            page(&c, AssetQuery { suggestion: Some(target), ..queue() })["total"],
            count
        );
    }
    s.update(Some(&rev), |disk| {
        disk.assets = c.assets;
        Ok(())
    })
    .unwrap();
    let confirm = |c: &mut CatalogFile| {
        sets::confirm(
            &i.repo,
            c,
            &id,
            &input(json!({"category":"art/b"})),
        )
    };
    let (rev, c, ()) = s.patch_snapshot(None, confirm).unwrap();
    assert_eq!(s.patch(Some(&rev), confirm).unwrap().0, rev);
    assert!(paths.iter().all(|&p| c.assets[p].suggestion.is_none()));
    let detail = payload(sets::detail(&i, &h, &c, &rev, &id).unwrap());
    assert_eq!(detail["items"][0]["category_source"], "set");
    assert_eq!(detail["items"][0]["category"], "art/b");
    assert_eq!(detail["items"][2]["category_source"], "human");
    assert_eq!(detail["items"][2]["category"], "misc");
    assert_eq!(page(&c, queue())["total"], 0);
    let tree = i.taxonomy(&c);
    assert_eq!(
        (
            tree.counts.assets.set,
            tree.counts.assets.human,
            tree.counts.assets.rule
        ),
        (2, 1, 2)
    );
    assert_eq!(tree.assets[0].count, 2);
    assert_eq!(tree.assets[0].suggested, 0);
    assert_eq!(tree.counts.assets.suggested_sets, 0);
    assert_eq!(tree.counts.assets.suggested, 0);
    let pending = classify::pending(&i, &c, Scope::Assets, &[], 0, 50).unwrap();
    assert!(pending.items.is_empty());
}

#[test]
fn asset_sets_filter_cover_previews_and_members_across_all_member_filters() {
    let paths = [
        "lab/cover.png",
        "lab/shape.glb",
        "other.glb",
        "lab/extra.png",
        "build/noise.glb",
    ];
    let (_dir, i, store) = fixture(&paths);
    assert!(i.repo.file(paths[4]).unwrap().noise);
    let (_, mut c, id) = store.patch_snapshot(None, |c| {
        sets::create(&i.repo, c, &input(json!({"title":"Machine","paths":paths})))
    }).unwrap();
    let set = c.sets.get_mut(&id).unwrap();
    set.cover = Some(paths[0].into());
    set.members.push("missing.wav".into());
    c.assets.entry(paths[0].into()).or_default().tags.push("shared".into());
    let meta = c.assets.entry(paths[2].into()).or_default();
    meta.category = Some("art/a".into());
    meta.category_source = Some(CatalogSource::Human);
    meta.tags = vec!["shared".into(), "metal".into()];
    meta.status = EffectiveStatus::Status(AssetStatus::Approved);
    meta.cleanup = Some(Cleanup::ToClean);
    let h = HygieneView::default();
    let page = |q| payload(assets::page(&i, &h, &c, &q).unwrap());
    let collapse = AssetQuery { collapse: true, ..Default::default() };

    let unfiltered = page(collapse);
    let item = &unfiltered["items"][0];
    assert_eq!(item["path"], paths[0]);
    assert_eq!(item["set"]["size"], 6);
    assert_eq!(item["set"]["kinds"], json!(["image", "model", "audio"]));
    assert_eq!(item["set"]["previews"], json!([paths[3], paths[1], paths[2]]));
    assert!(item["set"].get("matching_size").is_none());
    assert!(item["set"].get("matching_members").is_none());

    let models = page(AssetQuery { kind: Some("model"), ..collapse });
    let item = &models["items"][0];
    assert_eq!(models["total"], 1);
    assert_eq!(item["path"], paths[1]);
    assert_eq!(item["kind"], "model");
    assert_eq!(item["set"]["previews"], json!([paths[2], paths[4]]));
    assert_eq!(item["set"]["kinds"], json!(["model"]));
    assert_eq!(item["set"]["size"], 6);
    assert_eq!(item["set"]["matching_size"], 3);
    assert_eq!(item["set"]["matching_members"], json!([paths[1], paths[2], paths[4]]));

    let no_noise = page(AssetQuery { kind: Some("model"), include_noise: false, ..collapse });
    assert_eq!(no_noise["items"][0]["set"]["matching_members"], json!([paths[1], paths[2]]));
    assert_eq!(no_noise["items"][0]["set"]["previews"], json!([paths[2]]));

    let shared = page(AssetQuery { tag: Some("shared"), ..collapse });
    assert_eq!(shared["items"][0]["path"], paths[0]);
    assert_eq!(shared["items"][0]["set"]["matching_members"], json!([paths[0], paths[2]]));
    assert_eq!(shared["items"][0]["set"]["previews"], json!([paths[2]]));
    assert_eq!(shared["items"][0]["set"]["kinds"], json!(["image", "model"]));

    for (label, q) in [
        ("tag", AssetQuery { tag: Some("metal"), ..collapse }),
        ("category", AssetQuery { category: Some("art"), ..collapse }),
        ("status", AssetQuery { status: Some("approved"), ..collapse }),
        ("cleanup", AssetQuery { cleanup: Some("to_clean"), ..collapse }),
        ("text", AssetQuery { text: Some("other.glb"), ..collapse }),
        ("combined", AssetQuery { kind: Some("model"), tag: Some("shared"), ..collapse }),
    ] {
        let filtered = page(q);
        assert_eq!(filtered["total"], 1, "{label}");
        assert_eq!(filtered["items"][0]["path"], paths[2]);
        assert_eq!(filtered["items"][0]["set"]["previews"], json!([]));
        assert_eq!(filtered["items"][0]["set"]["matching_size"], 1);
        assert_eq!(filtered["items"][0]["set"]["matching_members"], json!([paths[2]]));
    }
    let zoned = page(AssetQuery { kind: Some("model"), zone: Some("lab"), ..collapse });
    assert_eq!(zoned["items"][0]["path"], paths[1]);
    assert_eq!(zoned["items"][0]["set"]["matching_members"], json!([paths[1]]));
    let title = page(AssetQuery { text: Some("machine"), ..collapse });
    assert_eq!(title["items"][0]["path"], paths[0]);
    assert_eq!(title["items"][0]["set"]["matching_size"], 5);
    let expanded = page(AssetQuery { collapse: false, kind: Some("model"), ..collapse });
    assert_eq!(expanded["total"], 3);
    assert!(expanded["items"][0]["set"].get("matching_members").is_none());
}

#[test]
fn direct_category_filters_apply_before_collapsing_and_do_not_reuse_recursive_pages() {
    let (_dir, i, _) = fixture(&["a.png", "b.png", "c.png", "d.png"]);
    let mut catalog = CatalogFile::default();
    sets::create(&i.repo, &mut catalog, &input(json!({
        "title":"Pair", "paths":["a.png", "b.png"], "category":"art/a"
    }))).unwrap();
    catalog.sets.values_mut().next().unwrap().cover = Some("a.png".into());
    for (path, category) in [("b.png", "art"), ("c.png", "art/b")] {
        let meta = catalog.assets.entry(path.into()).or_default();
        meta.category = Some(category.into());
        meta.category_source = Some(CatalogSource::Human);
    }
    let h = HygieneView::default();
    let cache = assets::PageCache::default();
    let page = |q: AssetQuery| payload(cache.page(&i, &h, &catalog, "snapshot", &q).unwrap());
    let recursive = AssetQuery { collapse: true, category: Some("art"), ..Default::default() };
    let direct = AssetQuery { descendants: false, ..recursive };
    let tree = page(recursive);
    assert_eq!(tree["total"], 2);
    assert_eq!(tree["items"][0]["path"], "a.png");
    let current = page(direct);
    assert_eq!(current["total"], 1);
    assert_eq!(current["items"][0]["path"], "b.png");
    assert_eq!(current["items"][0]["set"]["matching_members"], json!(["b.png"]));
    assert_eq!(page(recursive), tree);
    assert_eq!(page(AssetQuery { collapse: false, ..direct })["total"], 1);
    assert_eq!(page(AssetQuery { category: Some("art,_none"), ..direct })["total"], 2);
    assert_eq!(page(AssetQuery { category: None, ..direct })["total"], 3);
}

#[test]
fn asset_sets_orphan_class_selects_a_matching_member() {
    use repograph_core::assets::OrphanClass;
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    put(root, "readme.md", "[used](cover.png)\n[dir](related/)");
    for path in ["cover.png", "member.png", "related/side.png"] {
        put(root, path, path);
    }
    let i = Index::build(root.into(), Settings::inferred(root).unwrap()).unwrap();
    let mut c = CatalogFile::default();
    sets::create(
        &i.repo,
        &mut c,
        &input(json!({"title":"One","paths":["cover.png","member.png","related/side.png"]})),
    ).unwrap();
    let id = c.sets.keys().next().unwrap().clone();
    c.sets.get_mut(&id).unwrap().cover = Some("cover.png".into());
    let h = HygieneView::default();
    for (class, expected) in [
        (OrphanClass::Silent, "member.png"),
        (OrphanClass::Indirect, "related/side.png"),
    ] {
        let page = payload(assets::page(&i, &h, &c, &AssetQuery {
            collapse: true,
            reference: Some("orphan"),
            orphan_class: Some(class),
            ..Default::default()
        }).unwrap());
        assert_eq!(page["total"], 1);
        assert_eq!(page["items"][0]["path"], expected);
        assert_eq!(page["items"][0]["set"]["matching_size"], 1);
        assert_eq!(page["items"][0]["set"]["matching_members"], json!([expected]));
        assert_eq!(page["items"][0]["set"]["previews"], json!([]));
    }
}

#[test]
fn suggested_sets_matches_the_non_noise_queue_including_null_targets() {
    let paths = [
        "lab/proposal.png",
        "lab/proposal.glb",
        "lab/reviewed.png",
        "lab/reviewed.glb",
        "lab/quiet.png",
        "lab/quiet.glb",
        "lab/loose.png",
        "build/noise.png",
        "guide.md",
    ];
    let (_dir, i, store) = fixture(&paths);
    for (title, members) in [("Reviewed", &paths[2..4]), ("Quiet", &paths[4..6])] {
        store
            .patch(None, |c| {
                sets::create(
                    &i.repo,
                    c,
                    &input(json!({
                        "title":title, "paths":members, "category":"art"
                    })),
                )
            })
            .unwrap();
    }
    let mut proposed = proposal(&paths[..2], "art");
    proposed["category"] = Value::Null;
    let submission = input(json!({"items":[proposed]}));
    let (_, mut c, _) = store
        .patch_snapshot(None, |c| sets::propose(&i.repo, c, &submission, "agent"))
        .unwrap();
    let mut visual = suggestion("art");
    visual.category = None;
    visual.needs_vision = true;
    for p in &paths[2..4] {
        c.assets.entry((*p).into()).or_default().suggestion = Some(suggestion("misc"));
    }
    c.assets.entry(paths[4].into()).or_default().suggestion = Some(suggestion("art"));
    for p in &paths[6..8] {
        c.assets.entry((*p).into()).or_default().suggestion = Some(visual.clone());
    }
    c.docs.entry(paths[8].into()).or_default().suggestion = Some(visual);

    let queue = |include_noise| {
        assets::page(
            &i,
            &HygieneView::default(),
            &c,
            &AssetQuery {
                suggested: true,
                collapse: true,
                include_noise,
                ..Default::default()
            },
        )
        .unwrap()
        .total
    };
    let counts = i.taxonomy(&c).counts;
    assert_eq!(counts.assets.suggested, 4);
    assert_eq!(counts.assets.needs_vision, 1);
    assert_eq!(counts.assets.suggested_sets, 2);
    assert_eq!(counts.assets.suggested_sets, queue(false));
    assert_eq!(queue(true), 3);
    let h = HygieneView::default();
    let by_file = assets::page(&i, &h, &c, &AssetQuery {
        suggestion: Some("misc"),
        ..Default::default()
    }).unwrap();
    assert_eq!(by_file.total, 2);
    assert_eq!(counts.docs.suggested_sets, counts.docs.suggested);
    assert_eq!(counts.docs.suggested_sets, 1);
}
#[test]
fn proposals_move_only_valid_members_and_missing_files_survive_edits() {
    let (dir, i, s) = fixture(&["a.png", "b.png", "c.png", "d.png", "e.png", "f.png"]);
    let (_, confirmed) = s
        .patch(None, |c| {
            sets::create(
                &i.repo,
                c,
                &input(json!({"title":"Manual","paths":["a.png","b.png"]})),
            )
        })
        .unwrap();
    let submit = |items: Vec<Value>| {
        s.patch(None, |c| {
            sets::propose(&i.repo, c, &input(json!({"items":items})), "agent")
        })
    };
    let (_, report) = submit(vec![
        proposal(&["c.png", "d.png"], "art"),
        proposal(&["c.png", "gone.png", "no.glb"], "bogus"),
        proposal(&["a.png", "c.png"], "art"),
    ])
    .unwrap();
    assert_eq!(report.written, 1);
    assert_eq!(report.rejected.len(), 2);
    let e = &report.rejected[0].error;
    assert!(e.contains("gone.png") && e.contains("no.glb") && e.contains("bogus"));
    let (_, c) = s.read().unwrap();
    let donor = c.sets.keys().find(|id| **id != confirmed).unwrap().clone();
    submit(vec![proposal(&["c.png", "e.png", "f.png"], "art")]).unwrap();
    let (rev, c) = s.read().unwrap();
    assert!(!c.sets.contains_key(&donor));
    assert_eq!(c.sets.len(), 2);
    let id = c.sets.keys().find(|id| **id != confirmed).unwrap();
    let (rev, _) = s
        .patch(Some(&rev), |c| {
            sets::patch(
                &i.repo,
                c,
                id,
                &input(json!({"roles":{"e.png":"concept"},"cover":"e.png"})),
            )
        })
        .unwrap();
    fs::remove_file(dir.path().join("e.png")).unwrap();
    let (rev, c, _) = s
        .patch_snapshot(Some(&rev), |c| {
            sets::patch(&i.repo, c, id, &input(json!({"note":"missing on disk"})))
        })
        .unwrap();
    let detail = payload(sets::detail(&i, &HygieneView::default(), &c, &rev, id).unwrap());
    assert_eq!(detail["missing"], json!(["e.png"]));
    assert_eq!(detail["members"].as_array().unwrap().len(), 3);
    assert_eq!(detail["items"].as_array().unwrap().len(), 2);
    assert_ne!(detail["cover_path"], "e.png");
    let (_, c, _) = s
        .patch_snapshot(Some(&rev), |c| {
            sets::patch(&i.repo, c, &confirmed, &input(json!({"add":["f.png"]})))
        })
        .unwrap();
    assert_eq!(c.sets[id].members, ["c.png", "e.png"]);
    let (_, c, kept) = s
        .patch_snapshot(None, |c| {
            sets::patch(&i.repo, c, id, &input(json!({"remove":["e.png"]})))
        })
        .unwrap();
    assert!(!kept);
    assert!(!c.sets.contains_key(id));
}
#[test]
fn dissolution_preserves_explicit_categories_and_file_metadata_but_never_accepts_a_proposal() {
    let paths = ["lab/a.png", "lab/b.png", "lab/c.png", "lab/d.png"];
    let (_dir, i, store) = fixture(&paths);
    let (_, mut c, id) = store.patch_snapshot(None, |c| sets::create(&i.repo, c, &input(json!({
        "title":"Group", "category":"art/a", "paths":paths
    })))).unwrap();
    let m = c.assets.get_mut(paths[0]).unwrap();
    m.status = EffectiveStatus::Status(AssetStatus::Approved);
    m.status_sha256 = m.sha256;
    m.tags.push("ink".into());
    m.review_note = "Keep".into();
    m.suggestion = Some(suggestion("art/b"));
    m.updated_at = "before".into();
    for (path, source) in [(paths[1], CatalogSource::Human), (paths[2], CatalogSource::Agent)] {
        let meta = c.assets.get_mut(path).unwrap();
        meta.category = Some("art/b".into());
        meta.category_source = Some(source);
    }
    c.assets.remove(paths[3]);
    let mut expected = payload(&c.assets);
    sets::dissolve(&mut c, &id).unwrap();
    let after = payload(&c.assets);
    assert_ne!(after[paths[0]]["updated_at"], "before");
    expected[paths[0]]["updated_at"] = after[paths[0]]["updated_at"].clone();
    expected[paths[0]]["category"] = json!("art/a");
    expected[paths[0]]["category_source"] = json!("human");
    assert_eq!(after[paths[0]], expected[paths[0]]);
    assert_eq!(after[paths[1]], expected[paths[1]]);
    assert_eq!(after[paths[2]], expected[paths[2]]);
    assert_eq!(after[paths[3]]["category"], "art/a");
    assert_eq!(after[paths[3]]["category_source"], "human");

    let mut c = CatalogFile::default();
    sets::propose(&i.repo, &mut c, &input(json!({"items":[proposal(&paths, "art/a")]})), "bot").unwrap();
    let id = c.sets.keys().next().unwrap().clone();
    c.assets.get_mut(paths[0]).unwrap().suggestion = Some(suggestion("art/b"));
    let before = payload(&c.assets);
    sets::patch(&i.repo, &mut c, &id, &input(json!({"remove":[paths[0]]}))).unwrap();
    sets::dissolve(&mut c, &id).unwrap();
    assert_eq!(payload(&c.assets), before);
    assert_eq!(i.taxonomy(&c).counts.assets.rule, paths.len());
}

#[test]
fn removing_members_keeps_their_current_subcategory_including_the_last_member() {
    let paths = ["lab/a.png", "lab/b.png", "lab/c.png"];
    let (_dir, i, store) = fixture(&paths);
    let (_, mut c, id) = store.patch_snapshot(None, |c| sets::create(&i.repo, c, &input(json!({
        "title":"Group", "category":"art/a", "paths":paths
    })))).unwrap();
    let set = c.sets.get_mut(&id).unwrap();
    set.cover = Some(paths[0].into());
    set.roles.insert(paths[0].into(), "concept".into());
    sets::patch(&i.repo, &mut c, &id, &input(json!({
        "remove":[paths[0]], "category":"art/b"
    }))).unwrap();
    assert_eq!(c.assets[paths[0]].category.as_deref(), Some("art/a"));
    assert!(c.sets[&id].cover.is_none() && c.sets[&id].roles.is_empty());
    assert_eq!(i.taxonomy(&c).counts.assets.set, 2);
    sets::patch(&i.repo, &mut c, &id, &input(json!({"remove":[paths[1]]}))).unwrap();
    assert!(c.sets.is_empty());
    for path in &paths[1..] {
        assert_eq!(c.assets[*path].category.as_deref(), Some("art/b"));
    }
    assert_eq!(i.taxonomy(&c).counts.assets.human, 3);
}

#[test]
fn transfers_keep_inheritance_when_the_receiver_has_no_confirmed_category() {
    let paths = ["a.png", "b.png", "c.png", "d.png"];
    let (_dir, i, _) = fixture(&paths);
    for merge in [false, true] {
        let mut c = CatalogFile::default();
        sets::create(&i.repo, &mut c, &input(json!({
            "title":"Donor", "category":"art/a", "paths":&paths[..2]
        }))).unwrap();
        let donor = c.sets.keys().next().unwrap().clone();
        sets::propose(&i.repo, &mut c, &input(json!({
            "items":[proposal(&paths[2..], "art/b")]
        })), "bot").unwrap();
        let receiver = c.sets.keys().find(|id| **id != donor).unwrap().clone();
        if merge {
            sets::stack(&i, &mut c, &input(json!({
                "source":{"set":donor}, "target":{"set":receiver}
            }))).unwrap();
        } else {
            sets::patch(&i.repo, &mut c, &receiver, &input(json!({"add":[paths[0]]}))).unwrap();
        }
        assert!(!c.sets.contains_key(&donor));
        assert_eq!(c.sets[&receiver].info.state, SetState::Proposed);
        sets::dissolve(&mut c, &receiver).unwrap();
        assert_eq!(c.assets[paths[0]].category.as_deref(), Some("art/a"));
        assert_eq!(c.assets[paths[1]].category.as_deref(), Some("art/a"));
        assert_eq!(i.taxonomy(&c).counts.assets.none, 2);
    }
}

#[test]
fn structural_candidates_cross_folders_without_grouping_unrelated_icons() {
    let paths = [
        "lab/astrolabe-study/render/front.png",
        "lab/astrolabe-study/render/back.png",
        "lab/astrolabe-study/models/astrolabe.glb",
        "exports/gilded_astrolabe_concept.png",
        "sprites/booth-v1-left.png",
        "reviews/booth-lv2-right.png",
        "ui/icons/bell.png",
        "ui/icons/cloud.png",
        "ui/icons/sun.png",
    ];
    let (_dir, i, s) = fixture(&paths);
    let batch = sets::candidates(&i.repo, &CatalogFile::default(), false, &Default::default());
    let group = batch
        .items
        .iter()
        .find(|g| g.paths.contains(&paths[0]))
        .unwrap();
    assert_eq!(group.paths.len(), 4);
    assert!(group.paths.contains(&paths[3]));
    assert!(group.clues.len() >= 2);
    assert!(
        batch
            .items
            .iter()
            .any(|g| g.paths.contains(&paths[4]) && g.paths.contains(&paths[5]))
    );
    assert!(
        !batch
            .items
            .iter()
            .any(|g| g.paths.iter().any(|p| p.starts_with("ui/icons/")))
    );
    let (_, c, _) = s
        .patch_snapshot(None, |c| {
            sets::create(
                &i.repo,
                c,
                &input(json!({"title":"Reviewed","paths":&paths[0..4]})),
            )
        })
        .unwrap();
    assert!(
        !sets::candidates(&i.repo, &c, false, &Default::default())
            .items
            .iter()
            .any(|g| g.paths.iter().any(|p| paths[..4].contains(p)))
    );
}

#[test]
fn variant_lanes_keep_distinct_subjects_without_absorbing_other_editions() {
    let paths = [
        "set/parts/booth/booth-lv2-glass.png",
        "set/parts/booth/booth-lv1.png",
        "set/previews/booth-v2.jpg",
        "set/sheets/booth-v2-blue.png",
        "set/parts/lighthouse/lighthouse-v2.png",
        "set/parts/lighthouse/lighthouse-v1.png",
        "set/previews/lighthouse.jpg",
        "set/sheets/lighthouse-v1-blue.png",
        "other/booth-v2.png",
    ];
    let (_dir, i, _) = fixture(&paths);
    let batch = sets::candidates(&i.repo, &CatalogFile::default(), false, &Default::default());
    for edition in [&paths[..4], &paths[4..8]] {
        let group = batch
            .items
            .iter()
            .find(|g| g.paths.contains(&edition[0]))
            .unwrap();
        assert_eq!(group.paths.len(), edition.len());
        assert!(edition.iter().all(|p| group.paths.contains(p)));
    }
}

#[test]
fn candidates_exclude_noise_before_grouping_unless_requested() {
    let paths = [
        "lab/lantern-front.png",
        "lab/lantern-back.png",
        "build/lantern-side.png",
        "lab/compass.png",
        "build/compass-front.png",
    ];
    let (_dir, i, _) = fixture(&paths);
    let c = CatalogFile::default();
    let visible = sets::candidates(&i.repo, &c, false, &Default::default());
    assert_eq!(visible.items.len(), 1);
    assert_eq!(visible.items[0].paths, [paths[1], paths[0]]);
    let all = sets::candidates(&i.repo, &c, true, &Default::default());
    assert_eq!(all.items.len(), 2);
    assert!(
        paths
            .iter()
            .all(|p| all.items.iter().any(|g| g.paths.contains(p)))
    );
}

#[test]
fn untitled_leaf_subject_folder_groups_all_members_without_cross_folder_layer_pairing() {
    let white_owl = [
        "UserSpace/pic/char/White_OWL/Layer 0.png",
        "UserSpace/pic/char/White_OWL/Layer 0 2.png",
        "UserSpace/pic/char/White_OWL/Layer 0 3.png",
        "UserSpace/pic/char/White_OWL/Pasted Image.png",
        "UserSpace/pic/char/White_OWL/tool-2026-11-28-4069-character-turnaround.png",
    ];
    let other_chars = [
        "UserSpace/pic/char/Red_Knight/Layer 0.png",
        "UserSpace/pic/char/Blue_Mage/Layer 0.png",
    ];
    let collection = [
        "docs/art/review-batch/portraits/portrait-architect.png",
        "docs/art/review-batch/portraits/portrait-blacksmith.png",
        "docs/art/review-batch/portraits/portrait-marcus.png",
        "docs/art/review-batch/portraits/portraits-ch1-core.jpg",
        "daily/2026-11-28-tower.png",
        "daily/2026-11-29-house.png",
    ];
    let all: Vec<&str> = white_owl
        .iter()
        .chain(&other_chars)
        .chain(&collection)
        .copied()
        .collect();
    let (_dir, i, _) = fixture(&all);
    let batch = sets::candidates(&i.repo, &CatalogFile::default(), false, &Default::default());
    let owl_groups: Vec<_> = batch
        .items
        .iter()
        .filter(|g| g.paths.iter().any(|p| p.contains("White_OWL")))
        .collect();
    assert_eq!(owl_groups.len(), 1, "expected exactly one White_OWL group");
    assert_eq!(owl_groups[0].key, "white owl");
    assert_eq!(owl_groups[0].paths.len(), 5);
    for p in white_owl {
        assert!(owl_groups[0].paths.contains(&p), "missing {p}");
    }
    assert!(
        owl_groups[0]
            .clues
            .iter()
            .any(|c| c.contains("主體資料夾：UserSpace/pic/char/White_OWL"))
    );
    for p in other_chars {
        assert!(
            !batch.items.iter().any(|g| g.paths.contains(&p)),
            "{p} should not be cross-folder paired by Layer 0"
        );
    }
    assert!(
        !batch
            .items
            .iter()
            .any(|g| g.paths.iter().any(|p| p.starts_with("docs/art/review-batch/portraits/")))
    );
    assert!(
        !batch
            .items
            .iter()
            .any(|g| g.paths.iter().any(|p| p.starts_with("daily/")))
    );
}

#[test]
fn subject_folder_outranks_internal_stem_subset_and_similar_surfaces_remaining_siblings() {
    let paths = [
        "UserSpace/pic/char/White_OWL/Layer 0.png",
        "UserSpace/pic/char/White_OWL/Layer 0 2.png",
        "UserSpace/pic/char/White_OWL/Layer 0 3.png",
        "UserSpace/pic/char/White_OWL/Pasted Image.png",
        "UserSpace/pic/char/White_OWL/tool-2026-11-28-4069-turnaround.png",
        "UserSpace/pic/char/Crimson_Fox/Layer 0.png",
        "UserSpace/pic/char/Crimson_Fox/Layer 0 2.png",
        "UserSpace/pic/char/Crimson_Fox/Pasted Image.png",
        "UserSpace/pic/char/Crimson_Fox/sword-v1.png",
        "UserSpace/pic/char/Crimson_Fox/sword-v2.png",
        "docs/art/portraits/portrait-alpha.png",
        "docs/art/portraits/portrait-beta.png",
        "docs/art/portraits/portrait-gamma.png",
    ];
    let (_dir, i, s) = fixture(&paths);
    let batch = sets::candidates(&i.repo, &CatalogFile::default(), false, &Default::default());
    let fox = batch
        .items
        .iter()
        .find(|g| g.key == "crimson fox")
        .expect("crimson fox subject folder candidate");
    assert_eq!(fox.paths.len(), 5);

    let mut proposed_owl = proposal(&paths[0..3], "art");
    proposed_owl["title"] = json!("White_OWL");
    let mut proposed_portraits = proposal(&paths[10..12], "art");
    proposed_portraits["title"] = json!("Two Portraits");
    let (_, c, _) = s
        .patch_snapshot(None, |c| {
            sets::propose(
                &i.repo,
                c,
                &input(json!({"items":[proposed_owl, proposed_portraits]})),
                "agent",
            )
        })
        .unwrap();
    let owl_id = c
        .sets
        .values()
        .find(|set| set.info.title == "White_OWL")
        .unwrap()
        .info
        .id
        .clone();
    let portraits_id = c
        .sets
        .values()
        .find(|set| set.info.title == "Two Portraits")
        .unwrap()
        .info
        .id
        .clone();
    let h = repograph_core::hygiene::HygieneView::default();
    let sim_owl = sets::similar(&i, &h, &c, "rev-1", &Default::default(), &owl_id, 24).unwrap();
    assert_eq!(sim_owl.revision, "rev-1");
    let sim_paths: Vec<_> = sim_owl.items.iter().map(|it| it.item.path).collect();
    assert_eq!(sim_paths, vec![paths[3], paths[4]]);
    assert!(sim_owl.items.iter().all(|it| it.source == SimilarSource::SameFolder && it.distance.is_none()));

    let sim_portraits = sets::similar(&i, &h, &c, "rev-1", &Default::default(), &portraits_id, 24).unwrap();
    assert!(sim_portraits.items.is_empty());

    let preview_owl = sets::folder_preview(&i, &h, &c, "rev-1", paths[3]).unwrap();
    assert_eq!(preview_owl.revision, "rev-1");
    assert_eq!(preview_owl.folder, "UserSpace/pic/char/White_OWL");
    assert_eq!(preview_owl.suggested_title, "White_OWL");
    assert!(preview_owl.subject_folder);
    assert_eq!(preview_owl.items.len(), 2);

    let preview_portraits = sets::folder_preview(&i, &h, &c, "rev-1", paths[12]).unwrap();
    assert_eq!(preview_portraits.revision, "rev-1");
    assert_eq!(preview_portraits.folder, "docs/art/portraits");
    assert_eq!(preview_portraits.suggested_title, "portraits");
    assert!(!preview_portraits.subject_folder);
    assert_eq!(preview_portraits.items.len(), 1);
}

#[test]
fn tool_default_evidence_stays_leaf_scoped_and_date_only_stems_are_not_untitled() {
    let paths = [
        "cast/Knight/Layer 0.png",
        "cast/Mage/Pasted Image.png",
        "roster/01/Layer 0.png",
        "roster/02/Pasted Image.png",
        "slots/render-01/front.png",
        "slots/render-02/back.png",
        "dated/2026-11-28.png",
        "dated/2026-11-29.png",
        "dated/bird.png",
        "hero/render/front.png",
        "hero/render/back.png",
    ];
    let (_dir, i, _s) = fixture(&paths);
    let batch = sets::candidates(&i.repo, &CatalogFile::default(), false, &Default::default());
    assert!(
        !batch
            .items
            .iter()
            .any(|g| g.paths.iter().any(|p| p.starts_with("cast/") || p.starts_with("roster/") || p.starts_with("slots/"))),
        "non-leaf parents must not group child folders' tool-default or numbered-subfolder files: {:?}",
        batch.items.iter().map(|g| (&g.key, &g.paths)).collect::<Vec<_>>()
    );
    assert!(
        !batch
            .items
            .iter()
            .any(|g| g.paths.iter().any(|p| p.starts_with("dated/"))),
        "date-only filenames must not count as untitled primary evidence"
    );
    let hero = batch
        .items
        .iter()
        .find(|g| g.key == "hero")
        .expect("structural view subfolder hero/render/{front,back}.png should still group");
    assert_eq!(hero.paths.len(), 2);

    let h = repograph_core::hygiene::HygieneView::default();
    let empty = CatalogFile::default();
    assert!(!sets::folder_preview(&i, &h, &empty, "empty", "dated/bird.png").unwrap().subject_folder);
}

#[test]
fn propose_unowned_protects_existing_proposed_sets_under_lock() {
    let paths = ["a.png", "b.png", "c.png"];
    let (_dir, i, s) = fixture(&paths);
    let (_, c1, first) = s
        .patch_snapshot(None, |c| {
            sets::propose_unowned(
                &i.repo,
                c,
                &input(json!({"items":[proposal(&["a.png", "b.png"], "art")]})),
                "agent-1",
            )
        })
        .unwrap();
    assert_eq!(first.written, 1);
    assert_eq!(c1.sets.len(), 1);

    let (_, c2, overlap) = s
        .patch_snapshot(None, |c| {
            sets::propose_unowned(
                &i.repo,
                c,
                &input(json!({"items":[proposal(&["b.png", "c.png"], "art")]})),
                "agent-2",
            )
        })
        .unwrap();
    assert_eq!(overlap.written, 0);
    assert_eq!(overlap.rejected.len(), 1);
    assert!(overlap.rejected[0].error.contains("已在其他素材組裡"));
    assert_eq!(c2.sets.len(), 1);
    assert_eq!(
        c2.sets.values().next().unwrap().members,
        vec!["a.png", "b.png"]
    );
}

#[test]
fn propose_unowned_rejects_stale_content_hashes_under_lock() {
    let paths = ["a.png", "b.png"];
    let (_dir, i, s) = fixture(&paths);
    let (_, c0, id) = s
        .patch_snapshot(None, |c| {
            sets::create(&i.repo, c, &input(json!({"title":"Temp","paths":paths})))
        })
        .unwrap();
    let hash_a = c0.assets["a.png"].sha256.as_ref().unwrap().to_string();
    s.update(None, |c| sets::dissolve(c, &id)).unwrap();
    let wrong_b = "0".repeat(64);
    let (_, c, res) = s
        .patch_snapshot(None, |c| {
            sets::propose_unowned(
                &i.repo,
                c,
                &input(json!({
                    "items": [{
                        "title": "Changed",
                        "paths": ["a.png", "b.png"],
                        "hashes": { "a.png": hash_a, "b.png": wrong_b },
                        "category": "art",
                        "reason": "reviewed",
                        "confidence": 0.9
                    }]
                })),
                "agent-1",
            )
        })
        .unwrap();
    assert_eq!(res.written, 0);
    assert_eq!(res.rejected.len(), 1);
    assert!(res.rejected[0].error.contains("在審閱後已變更"));
    assert!(c.sets.is_empty());
}

#[test]
fn stacking_two_files_uses_only_a_shared_subject_folder_and_the_drop_targets_category() {
    let paths = ["lab/Compass/Compass-front.png", "lab/Compass/Compass-side.png",
        "collection/lantern.png", "collection/crane.final.png"];
    let (_dir, index, store) = fixture(&paths);
    let stack = |source: &str, target: &str| {
        let request = input(json!({"source":{"path":source},"target":{"path":target}}));
        store.patch_snapshot(None, |c| sets::stack(&index, c, &request)).unwrap()
    };
    let (_, c, compass) = stack(paths[0], paths[1]);
    assert_eq!(c.sets[&compass].info.title, "Compass");
    assert_eq!(c.sets[&compass].info.category.as_deref(), Some("misc"));
    assert_eq!(c.sets[&compass].members, [paths[1], paths[0]]);
    let (_, c, crane) = stack(paths[2], paths[3]);
    assert_eq!(c.sets[&crane].info.title, "crane.final");
    assert!(c.sets[&crane].info.category.is_none());
    store.patch(None, |c| sets::patch(&index.repo, c, &crane, &input(json!({"category":"art"})))).unwrap();
    let (_, c, new) = stack(paths[0], paths[3]);
    assert_eq!(c.sets[&new].info.category.as_deref(), Some("art"));
    assert_eq!(c.sets.len(), 1, "the old two-member groups cannot keep a single member");
    assert_eq!(c.assets[paths[1]].category.as_deref(), Some("misc"));
    assert_eq!(c.assets[paths[2]].category.as_deref(), Some("art"));
    assert_eq!(index.taxonomy(&c).counts.assets.set, 2);
    let request = input(json!({"source":{"path":paths[0]},"target":{"set":new}}));
    let repeated = store.patch_snapshot(None, |c| sets::stack(&index, c, &request)).unwrap_err();
    assert_eq!(repeated.to_string(), "這個檔案已在這個素材組裡，不需要再加入。");
}

#[test]
fn undeclared_overrides_survive_and_structural_keys_work_without_policy() {
    let paths = ["one/proof.png", "two/proof.glb", "three/proof-render.png", "four/checked.png"];
    let (dir, _, store) = fixture(&paths);
    put(dir.path(), "repograph.toml", "");
    let index = || Index::build(dir.path().into(), Settings::load(dir.path(), None).unwrap()).unwrap();
    let i = index();
    let batch = sets::candidates(&i.repo, &CatalogFile::default(), false, &Default::default());
    assert!(batch.items.iter().any(|g| g.paths.contains(&paths[0]) && g.paths.contains(&paths[1])));
    let (_, id) = store.patch(None, |c| sets::create(&i.repo, c, &input(json!({"title":"Proof","paths":paths})))).unwrap();
    store.update(None, |c| {
        c.sets.get_mut(&id).unwrap().roles.insert(paths[0].into(), "proof".into());
        Ok(())
    }).unwrap();
    let (revision, c) = store.read().unwrap();
    let h = HygieneView::default();
    let detail = sets::detail(&i, &h, &c, &revision, &id).unwrap();
    assert_eq!(detail.items.iter().map(|item| item.role).collect::<Vec<_>>(), ["image", "model", "image", "image"]);
    assert_eq!(detail.set.roles[paths[0]], "proof");
    put(dir.path(), "repograph.toml", "use=['visual-assets']\n[[sets.roles]]\nid='proof'\nlabel='校樣'\nwords=['checked']\ncover_rank=-20");
    let i = index();
    let detail = sets::detail(&i, &h, &c, &revision, &id).unwrap();
    assert_eq!(detail.items.iter().map(|item| item.role).collect::<Vec<_>>(), ["proof", "model", "render", "proof"]);
    assert_eq!(detail.cover_path, paths[0]);
    assert_eq!(i.repo.settings.config.sets.role_definitions()[0].label.get(), "校樣");
}
