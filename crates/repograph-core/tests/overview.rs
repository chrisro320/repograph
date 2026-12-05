use repograph_core::{api::*, config::Settings, index::Index, overview};
use std::{fs, io::Write, path::Path};

fn create(root: &Path, path: &str) -> fs::File {
    let path = root.join(path);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::File::create(path).unwrap()
}

fn raster(root: &Path, path: &str, width: u32, height: u32, bytes: u64) {
    // The scan reads the raster header, not the pixel data.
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
        "[scan]\nnoise_files=['noisy.png']\n[zones.visual]\npaths=['visual']\nrole='production'\n\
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
        ("aux/a/data.bin", 80),
        ("aux/b/data.bin", 80),
        ("aux/c/data.bin", 80),
        ("aux/d/data.bin", 80),
        ("aux/empty/data.bin", 0),
    ] {
        create(root, path).set_len(bytes).unwrap();
    }
    let i = index(
        root,
        "[zones.scratch]\npaths=['staging','flat','aux','staging/kept/scratch-sub']\nrole='ephemeral'\n\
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
            ("aux/a", 80, 1),
            ("aux/b", 80, 1),
        ],
    );
    // Ephemeral hotspot total must never exceed total ephemeral bytes (mixed-role production subtree excluded).
    let eph_bytes: u64 = o.zones.iter().filter(|z| z.role == ZoneRole::Ephemeral).map(|z| z.bytes).sum();
    let shown_bytes: u64 = o.ephemeral_hotspots.iter().map(|d| d.bytes).sum();
    assert!(shown_bytes <= eph_bytes);
    assert!(o.ephemeral_hotspots.iter().all(|d| {
        d.zone.as_deref() == Some("scratch") && d.role == Some(ZoneRole::Ephemeral)
    }));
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
    // UV texture and chroma-key sheet should lose to real artwork even with larger bytes.
    raster(root, "art/textures/Model_BaseColor.png", 2048, 2048, 4_000_000);
    raster(root, "art/sheets/hero-green.png", 1920, 1080, 3_000_000);
    // Real PNG pixel test: bright colorful full-bleed scene beats pitch-black frame and chroma-green frame.
    real_png(root, "art/renders/dark-night.png", 720, 420, |_, _| [8, 9, 12, 255]);
    real_png(root, "art/renders/chroma-cutout.png", 720, 420, |_, _| [10, 220, 20, 255]);
    real_png(root, "art/renders/vibrant-scene.png", 720, 420, |x, y| {
        let r = ((x * 210 / 720) + 35) as u8;
        let g = ((y * 170 / 420) + 45) as u8;
        let b = (((x + y) * 140 / 1140) + 55) as u8;
        [r, g, b, 255]
    });
    // Texture-only zone still gets a texture fallback when no showcase art exists.
    raster(root, "texonly/textures/Wood_BaseColor.png", 1024, 1024, 500_000);
    // Two zones sharing an identical copy of the top image should pick distinct covers.
    real_png(root, "stage/shared-top.png", 720, 420, |x, y| {
        [((x * 200 / 720) + 40) as u8, ((y * 180 / 420) + 40) as u8, 120, 255]
    });
    let shared_bytes = fs::read(root.join("stage/shared-top.png")).unwrap();
    fs::create_dir_all(root.join("export")).unwrap();
    fs::write(root.join("export/shared-copy.png"), &shared_bytes).unwrap();
    real_png(root, "export/alt-scene.png", 720, 420, |x, y| {
        [160, ((x * 160 / 720) + 50) as u8, ((y * 170 / 420) + 45) as u8, 255]
    });
    // Ensure stage has strictly more bytes than export so stage claims shared-top first.
    create(root, "stage/pad.bin").set_len(2_000_000).unwrap();
    // Corrupt PNG in the best tier should lose to a valid decoded image after prewarm.
    raster(root, "corrupt/bad-large.png", 1280, 720, 400_000);
    real_png(root, "corrupt/good-valid.png", 720, 420, |x, y| {
        [((x * 190 / 720) + 45) as u8, 120, ((y * 170 / 420) + 50) as u8, 255]
    });
    // Technical-named image is demoted, not vetoed, when it is the zone's sole image.
    raster(root, "math/normal-distribution.png", 640, 400, 10_000);

    let i = index(
        root,
        "[zones.art]\npaths=['art']\nrole='experiment'\n\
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
