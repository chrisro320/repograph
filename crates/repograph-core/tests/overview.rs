use repograph_core::{api::*, config::Settings, index::Index, overview};
use std::{fs, io::Write, path::Path};

fn create(root: &Path, path: &str) -> fs::File {
    let path = root.join(path);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::File::create(path).unwrap()
}

fn raster(root: &Path, path: &str, width: u32, height: u32, bytes: u64) {
    let mut file = create(root, path);
    file.write_all(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR").unwrap();
    file.write_all(&width.to_be_bytes()).unwrap();
    file.write_all(&height.to_be_bytes()).unwrap();
    file.write_all(b"\x08\x06\0\0\0").unwrap();
    file.set_len(bytes).unwrap();
}

fn index(root: &Path, config: &str) -> Index {
    fs::write(root.join("repograph.toml"), config).unwrap();
    Index::build(root.into(), Settings::load(root, None).unwrap()).unwrap()
}

#[test]
fn pinned_document_status_tracks_catalog_without_changing_pin_order_or_missing_paths() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    for (path, title) in [("old.md", "Old"), ("new.md", "New"), ("pending.md", "Pending"), ("plain.md", "Plain")] {
        create(root, path).write_all(format!("# {title}\n").as_bytes()).unwrap();
    }
    let config = "[project]\nkey_docs=['old.md','pending.md','plain.md','missing.md']\n";
    let i = index(root, config);
    let mut catalog = CatalogFile::default();
    catalog.docs.insert("old.md".into(), DocMeta { maturity: Some(Maturity::Archived), replaced_by: Some("new.md".into()), ..Default::default() });
    catalog.docs.insert("pending.md".into(), DocMeta { maturity: Some(Maturity::Settled), replaced_by: Some("absent.md".into()), ..Default::default() });
    let hygiene = Hygiene::default();
    let overview = overview::build(&i, &hygiene, &catalog, None).unwrap();
    let rows = &overview.project.key_docs;
    assert_eq!(rows.iter().map(|row| row.path).collect::<Vec<_>>(), ["old.md", "pending.md", "plain.md", "missing.md"]);
    assert_eq!(rows[0].title, "Old");
    assert_eq!(rows[0].maturity, Some(Maturity::Archived));
    assert!(rows[0].exists && rows[0].has_newer_version && !rows[0].newer_version_missing);
    assert!(rows[1].exists && rows[1].has_newer_version && rows[1].newer_version_missing);
    assert!(rows[2].exists && !rows[2].has_newer_version && !rows[2].newer_version_missing);
    assert!(!rows[3].exists && rows[3].maturity.is_none() && !rows[3].has_newer_version);
    let json = serde_json::to_value(&overview).unwrap();
    assert_eq!(json["project"]["key_docs"][0]["maturity"], "archived");
    assert_eq!(json["project"]["key_docs"][1]["newer_version_missing"], true);
    catalog.docs.get_mut("old.md").unwrap().maturity = Some(Maturity::Settled);
    catalog.docs.get_mut("old.md").unwrap().replaced_by = None;
    let refreshed = overview::build(&i, &hygiene, &catalog, None).unwrap();
    assert_eq!(refreshed.project.key_docs[0].maturity, Some(Maturity::Settled));
    assert!(!refreshed.project.key_docs[0].has_newer_version);
    assert_eq!(fs::read_to_string(root.join("repograph.toml")).unwrap(), config);
}

#[test]
fn zones_pick_the_best_displayable_raster_and_leave_doc_only_zones_without_covers() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    for (path, width, height, bytes) in [
        ("visual/Z-cover.png", 256, 144, 128),
        ("visual/A-cover.PNG", 256, 144, 128),
        ("visual/portrait.png", 256, 512, 4096),
        ("visual/small.png", 96, 96, 4096),
        ("visual/Panel-MASK.png", 512, 256, 4096),
        ("visual/panel_ao.png", 512, 256, 4096),
        ("visual/tiny.png", 32, 32, 4096),
        ("visual/noisy.png", 512, 256, 4096),
        ("icons/tiny.png", 32, 48, 128),
        ("gallery/chaos-banner.png", 256, 144, 256),
    ] {
        raster(root, path, width, height, bytes);
    }
    fs::write(
        root.join("visual/vector.svg"),
        format!("<svg width='512' height='256'>{}</svg>", " ".repeat(4096)),
    )
    .unwrap();
    create(root, "guide/start.md").write_all(b"# Start").unwrap();
    let i = index(
        root,
        "use=['visual-assets']\n[scan]\nnoise_files=['noisy.png']\n[zones.visual]\npaths=['visual']\nrole='production'\n\
         [zones.icons]\npaths=['icons']\nrole='production'\n\
         [zones.gallery]\npaths=['gallery']\nrole='production'\n\
         [zones.guide]\npaths=['guide']\nrole='canonical'",
    );
    let h = Hygiene::default();
    let o = overview::build(&i, &h, &CatalogFile::default(), None).unwrap();
    let cover = |id| &o.zones.iter().find(|zone| zone.id == id).unwrap().cover;
    let path = "visual/A-cover.PNG";
    assert_eq!(
        cover("visual").as_ref(),
        Some(&CoverPreview {
            path,
            mtime: timestamp(i.repo.file(path).unwrap().mtime),
        })
    );
    assert_eq!(cover("icons").as_ref().unwrap().path, "icons/tiny.png");
    assert_eq!(cover("gallery").as_ref().unwrap().path, "gallery/chaos-banner.png");
    assert!(cover("guide").is_none());
}

#[test]
fn taxonomy_ranks_effective_asset_covers_across_the_subtree_but_never_covers_docs() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    raster(root, "visual/wide.png", 320, 180, 128);
    raster(root, "visual/tall.png", 160, 320, 512);
    raster(root, "visual/direct.png", 640, 320, 512);
    create(root, "guide/start.md").write_all(b"# Start").unwrap();
    let i = index(
        root,
        r#"[zones.visual]
paths=['visual']
role='production'
[zones.guide]
paths=['guide']
role='canonical'
[taxonomy]
assets=[{id='pictures',label='Pictures'},{id='pictures/stills',label='Stills'},{id='other',label='Other'}]
docs=[{id='guides',label='Guides'},{id='guides/start',label='Start'}]
rules=[
    {scope='assets',glob='visual/direct.png',category='other'},
    {scope='assets',glob='visual/**',category='pictures'},
    {scope='docs',glob='guide/**',category='guides/start'},
]
"#,
    );
    let mut c = CatalogFile::default();
    let category = |id: &str| AssetMeta {
        category: Some(id.into()),
        category_source: Some(CatalogSource::Human),
        ..Default::default()
    };
    c.assets.insert("visual/wide.png".into(), category("pictures/stills"));
    let tax = i.taxonomy(&c);
    let pictures = &tax.assets[0];
    let stills = &pictures.children[0];
    assert_eq!(pictures.count, 2);
    assert_eq!(stills.cover.as_ref().unwrap().path, "visual/wide.png");
    assert_eq!(pictures.cover, stills.cover);
    assert_eq!(tax.docs[0].children[0].count, 1);
    assert!(tax.docs[0].cover.is_none());
    assert!(tax.docs[0].children[0].cover.is_none());

    c.assets.insert("visual/direct.png".into(), category("pictures"));
    let tax = i.taxonomy(&c);
    assert_eq!(tax.assets[0].cover.as_ref().unwrap().path, "visual/direct.png");
}

#[test]
fn ephemeral_hotspots_count_only_ephemeral_files_split_at_most_twice_and_rank_without_hygiene() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    for (path, bytes) in [
        ("staging/own.bin", 600),
        ("staging/first/bundle/inner/a.bin", 400),
        ("staging/second/b.bin", 300),
        ("staging/kept/c.bin", 5_000),
        ("staging/kept/scratch-sub/x.bin", 120),
        ("flat/own.bin", 600),
        ("flat/minor/d.bin", 100),
        ("auxiliary/a/data.bin", 80),
        ("auxiliary/b/data.bin", 80),
        ("auxiliary/c/data.bin", 80),
        ("auxiliary/d/data.bin", 80),
        ("auxiliary/empty/data.bin", 0),
    ] {
        create(root, path).set_len(bytes).unwrap();
    }
    let i = index(
        root,
        "[zones.scratch]\npaths=['staging','flat','auxiliary','staging/kept/scratch-sub']\nrole='ephemeral'\n\
         [zones.kept]\npaths=['staging/kept']\nrole='production'",
    );
    let h = Hygiene::default();
    let o = overview::build(&i, &h, &CatalogFile::default(), None).unwrap();
    assert_eq!(o.health.hygiene_state, JobState::Pending);
    assert_eq!(
        o.ephemeral_hotspots
            .iter()
            .map(|d| (d.path.as_ref(), d.bytes, d.files))
            .collect::<Vec<_>>(),
        [
            ("flat", 700, 2),
            ("staging/first/bundle", 400, 1),
            ("staging/second", 300, 1),
            ("staging/kept/scratch-sub", 120, 1),
            ("auxiliary/a", 80, 1),
            ("auxiliary/b", 80, 1),
        ],
    );
    let eph_bytes: u64 = o.zones.iter().filter(|z| z.role == ZoneRole::Ephemeral).map(|z| z.bytes).sum();
    let shown_bytes: u64 = o.ephemeral_hotspots.iter().map(|d| d.bytes).sum();
    assert!(shown_bytes <= eph_bytes);
    assert!(o.ephemeral_hotspots.iter().all(|d| {
        d.zone.as_deref() == Some("scratch") && d.role == Some(ZoneRole::Ephemeral)
    }));
}

#[test]
fn zones_count_files_changed_within_the_last_thirty_days() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let day = std::time::Duration::from_secs(24 * 60 * 60);
    for (path, age) in [("work/fresh.md", 0), ("work/edge.md", 29), ("work/stale.md", 31), ("old/notes.md", 400)] {
        create(root, path).set_modified(std::time::SystemTime::now() - day * age).unwrap();
    }
    let i = index(root, "[zones.work]\npaths=['work']\n[zones.old]\npaths=['old']");
    let h = Hygiene::default();
    let o = overview::build(&i, &h, &CatalogFile::default(), None).unwrap();
    let recent = |id: &str| o.zones.iter().find(|z| z.id == id).unwrap().recent_files;
    assert_eq!((recent("work"), recent("old")), (2, 0));
}

fn real_png(root: &Path, path: &str, width: u32, height: u32, mut pixel: impl FnMut(u32, u32) -> [u8; 4]) {
    let full = root.join(path);
    fs::create_dir_all(full.parent().unwrap()).unwrap();
    let mut img = image::RgbaImage::new(width, height);
    for y in 0..height {
        for x in 0..width {
            img.put_pixel(x, y, image::Rgba(pixel(x, y)));
        }
    }
    img.save(&full).unwrap();
}

#[test]
fn cover_selection_avoids_uv_textures_chroma_and_dark_frames_and_dedups_across_zones() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    raster(root, "art/textures/Model_BaseColor.png", 2048, 2048, 4_000_000);
    raster(root, "art/sheets/hero-green.png", 1920, 1080, 3_000_000);
    real_png(root, "art/renders/dark-night.png", 720, 420, |_, _| [8, 9, 12, 255]);
    real_png(root, "art/renders/chroma-cutout.png", 720, 420, |_, _| [10, 220, 20, 255]);
    real_png(root, "art/renders/vibrant-scene.png", 720, 420, |x, y| {
        let r = ((x * 210 / 720) + 35) as u8;
        let g = ((y * 170 / 420) + 45) as u8;
        let b = (((x + y) * 140 / 1140) + 55) as u8;
        [r, g, b, 255]
    });
    raster(root, "texonly/textures/Wood_BaseColor.png", 1024, 1024, 500_000);
    real_png(root, "stage/shared-top.png", 720, 420, |x, y| {
        [((x * 200 / 720) + 40) as u8, ((y * 180 / 420) + 40) as u8, 120, 255]
    });
    let shared_bytes = fs::read(root.join("stage/shared-top.png")).unwrap();
    fs::create_dir_all(root.join("export")).unwrap();
    fs::write(root.join("export/shared-copy.png"), &shared_bytes).unwrap();
    real_png(root, "export/alt-scene.png", 720, 420, |x, y| {
        [160, ((x * 160 / 720) + 50) as u8, ((y * 170 / 420) + 45) as u8, 255]
    });
    create(root, "stage/pad.bin").set_len(2_000_000).unwrap();
    raster(root, "corrupt/bad-large.png", 1280, 720, 400_000);
    real_png(root, "corrupt/good-valid.png", 720, 420, |x, y| {
        [((x * 190 / 720) + 45) as u8, 120, ((y * 170 / 420) + 50) as u8, 255]
    });
    raster(root, "math/normal-distribution.png", 640, 400, 10_000);

    let i = index(
        root,
        "use=['visual-assets']\n[zones.art]\npaths=['art']\nrole='experiment'\n\
         [zones.texonly]\npaths=['texonly']\nrole='production'\n\
         [zones.stage]\npaths=['stage']\nrole='production'\n\
         [zones.export]\npaths=['export']\nrole='production'\n\
         [zones.corrupt]\npaths=['corrupt']\nrole='production'\n\
         [zones.math]\npaths=['math']\nrole='production'",
    );
    i.prewarm_cover_scores();
    let h = Hygiene::default();
    let o = overview::build(&i, &h, &CatalogFile::default(), None).unwrap();
    let cover = |id| o.zones.iter().find(|z| z.id == id).unwrap().cover.as_ref().unwrap().path;
    assert_eq!(cover("art"), "art/renders/vibrant-scene.png");
    assert_eq!(cover("texonly"), "texonly/textures/Wood_BaseColor.png");
    assert_eq!(cover("stage"), "stage/shared-top.png");
    assert_eq!(cover("export"), "export/alt-scene.png");
    assert_eq!(cover("corrupt"), "corrupt/good-valid.png");
    assert_eq!(cover("math"), "math/normal-distribution.png");
}

#[test]
fn taxonomy_previews_cap_at_four_prefer_distinct_sets_and_stay_direct_to_node() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    for path in [
        "art/props/direct-a.png",
        "art/props/direct-b.png",
        "art/props/inter/set1-a.png",
        "art/props/inter/set1-b.png",
        "art/props/inter/set1-c.png",
        "art/props/inter/set2-a.png",
        "art/props/inter/loose-a.png",
        "art/props/inter/loose-b.png",
        "art/props/inter/loose-c.png",
        "art/props/state/only-one.png",
    ] {
        raster(root, path, 640, 360, 4096);
    }
    let i = index(
        root,
        "[[taxonomy.assets]]\nid='props'\nlabel='道具'\n\
         [[taxonomy.assets]]\nid='props/inter'\nlabel='互動道具'\n\
         [[taxonomy.assets]]\nid='props/state'\nlabel='狀態道具'\n\
         [[taxonomy.rules]]\nscope='assets'\nglob='art/props/direct-*.png'\ncategory='props'\n\
         [[taxonomy.rules]]\nscope='assets'\nglob='art/props/inter/?*.png'\ncategory='props/inter'\n\
         [[taxonomy.rules]]\nscope='assets'\nglob='art/props/state/?*.png'\ncategory='props/state'\n",
    );
    let mut catalog = CatalogFile::default();
    let make_set = |id: &str, members: Vec<&str>, cover: &str| AssetSet {
        info: SetInfo {
            id: id.into(),
            title: id.into(),
            state: SetState::Confirmed,
            category: Some("props/inter".into()),
            note: String::new(),
            reason: String::new(),
            confidence: None,
            by: "human".into(),
            created_at: String::new(),
            updated_at: String::new(),
        },
        members: members.into_iter().map(String::from).collect(),
        cover: Some(cover.into()),
        roles: Default::default(),
    };
    catalog.sets.insert(
        "set-1".into(),
        make_set(
            "set-1",
            vec![
                "art/props/inter/set1-a.png",
                "art/props/inter/set1-b.png",
                "art/props/inter/set1-c.png",
            ],
            "art/props/inter/set1-b.png",
        ),
    );
    catalog.sets.insert(
        "set-2".into(),
        make_set(
            "set-2",
            vec!["art/props/inter/set2-a.png"],
            "art/props/inter/set2-a.png",
        ),
    );
    let tax = i.taxonomy(&catalog);
    let props = &tax.assets[0];
    assert_eq!(props.previews.len(), 2);
    assert!(props.previews.iter().all(|p| p.path.starts_with("art/props/direct-")));
    let inter = &props.children[0];
    let inter_paths: Vec<&str> = inter.previews.iter().map(|p| p.path).collect();
    assert_eq!(inter_paths.len(), 4);
    assert!(inter_paths.contains(&"art/props/inter/set1-b.png"));
    assert!(inter_paths.contains(&"art/props/inter/set2-a.png"));
    assert_eq!(
        inter_paths
            .iter()
            .filter(|p| p.starts_with("art/props/inter/set1-"))
            .count(),
        1
    );
    let state = &props.children[1];
    assert_eq!(state.previews.len(), 1);
    assert_eq!(state.previews[0].path, "art/props/state/only-one.png");
    assert_eq!(state.cover.as_ref().unwrap().path, "art/props/state/only-one.png");
}

#[test]
fn naming_penalties_only_change_zone_and_taxonomy_covers_when_enabled() {
    let dir = tempfile::tempdir().unwrap();
    for name in ["work/a-albedo.png", "work/b.png"] {
        raster(dir.path(), name, 640, 360, 256);
    }
    let rules = "[zones.work]\npaths=['work']\n[taxonomy]\nassets=[{id='work',label='Work'}]\nrules=[{scope='assets',glob='work/**',category='work'}]";
    for (packs, expected) in [("", "work/a-albedo.png"), ("use=['visual-assets']\n", "work/b.png")] {
        let i = index(dir.path(), &format!("{packs}{rules}"));
        let c = CatalogFile::default();
        let h = Hygiene::default();
        let overview = overview::build(&i, &h, &c, None).unwrap();
        assert_eq!(overview.zones[0].cover.as_ref().unwrap().path, expected);
        let taxonomy = i.taxonomy(&c);
        assert_eq!(taxonomy.assets[0].cover.as_ref().unwrap().path, expected);
        assert_eq!(taxonomy.assets[0].previews[0].path, expected);
    }
}
