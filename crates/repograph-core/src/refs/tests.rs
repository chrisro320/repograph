use crate::config::Settings;
use crate::{api::*, refs::index::RefIndex, scan::Repo};
use std::{fs, path::Path};

fn put(root: &Path, path: &str, text: &str) {
    let p = root.join(path);
    fs::create_dir_all(p.parent().unwrap()).unwrap();
    fs::write(p, text).unwrap();
}
fn scan(root: &Path) -> (Repo, RefIndex) {
    let mut settings = Settings::load(root, None).unwrap();
    settings
        .config
        .references
        .extensions
        .extend(["jsx".into(), "tsx".into()]);
    let repo = Repo::scan(root.into(), settings).unwrap();
    let refs = RefIndex::scan(&repo).unwrap();
    (repo, refs)
}

#[test]
fn scope_counts_all_non_noise_sources_and_only_text_skips() {
    use std::sync::Arc;
    let d = tempfile::tempdir().unwrap();
    let r = d.path();
    put(
        r,
        ".repograph/config.toml",
        "[references]\nextensions=['md', 'json']\n\
         [[references.patterns]]\nid='link'\nlabel='Link'\nregex='link:([^ ]+)'\nextensions=['txt', 'svg', 'layout']\n",
    );
    for p in [
        "a.md",
        "b.MD",
        "source.txt",
        "skip.py",
        "media.svg",
        "scene.layout",
        "skip.bin",
        "dist/noise.md",
        ".repograph/private.md",
    ] {
        put(r, p, "");
    }
    for p in ["big.json", "bigger.JSON"] {
        fs::File::create(r.join(p))
            .unwrap()
            .set_len(2 * 1024 * 1024 + 1)
            .unwrap();
    }
    let settings = Settings::load(r, Some(&r.join(".repograph/config.toml"))).unwrap();
    let repo = Arc::new(Repo::scan(r.into(), settings).unwrap());
    assert_eq!(repo.file("scene.layout").unwrap().kind, FileKind::Other);
    let refs = Arc::new(RefIndex::scan(&repo).unwrap());
    let report = crate::hygiene::HygieneJob::start(repo, refs)
        .unwrap()
        .wait()
        .unwrap();
    assert_eq!(
        serde_json::to_value(&report.ref_scope).unwrap(),
        serde_json::json!({
            "analysed": [
                {"ext":"md","files":2},
                {"ext":"layout","files":1},
                {"ext":"svg","files":1},
                {"ext":"txt","files":1}
            ],
            "skipped": [
                {"ext":"json","files":2,"reason":"too_large"},
                {"ext":"py","files":1,"reason":"extension"}
            ]
        })
    );
}

#[test]
fn markdown_mentions_resolution_positions_and_fences() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for p in [
        "assets/a file.png",
        "assets/tiles/tile.png",
        "docs/local/x.jpg",
        "local/x.jpg",
    ] {
        put(root, p, "");
    }
    let text = concat!(
        "😀 [one](../assets/a%20file.png?size=sm#材質)\n",
        "![tile](/assets/tiles/tile.png) and [self](#heading)\n",
        "[linked][dest] and ![photo][img]\n\n",
        "[dest]: ../assets/tiles/\n",
        "[img]: <../assets/a file.png> \"source photo\"\n\n",
        "`assets/tiles/` and local/x.jpg and `assets/not-yet.png` and ./nope.md\n",
        "32 texels/m; `32 texels/m`; someday/nope.png; maybe/; Unmade.png; https://host/assets/tiles/tile.png\n",
        "[missing](../../escape.png) [web](https://example.net/a.png#note) [email](mailto:test@example.net)\n",
        "````md\n[not indexed](../assets/ignored.png) `assets/also-ignored.png`\n```\n````\n",
        "<img src='../assets/tiles/tile.png' data-src=\"/assets/a%20file.png\">\n",
        "<style media=\"all\">.a{background:url('../assets/tiles/tile.png')}</style>\n",
    );
    put(root, "docs/note.md", text);
    let (_repo, index) = scan(root);
    let find = |kind, raw: &str| {
        index
            .records()
            .iter()
            .find(|r| r.kind == kind && r.raw == raw)
            .unwrap_or_else(|| panic!("absent {kind:?} {raw}: {:?}", index.records()))
    };
    let r = find(RefKind::MdLink, "../assets/a%20file.png?size=sm#材質");
    assert_eq!(r.target.as_deref(), Some("assets/a file.png"));
    assert_eq!(r.anchor.as_deref(), Some("材質"));
    assert_eq!((r.line, r.col), (1, "😀 [one](".encode_utf16().count() + 1));
    assert_eq!(
        find(RefKind::MdImage, "/assets/tiles/tile.png").target_type,
        TargetType::File
    );
    assert_eq!(
        find(RefKind::MdLink, "#heading").target.as_deref(),
        Some("docs/note.md")
    );
    assert_eq!(
        (
            find(RefKind::MdLink, "../assets/tiles/").line,
            find(RefKind::MdLink, "../assets/tiles/").target_type
        ),
        (5, TargetType::Dir)
    );
    assert_eq!(find(RefKind::MdImage, "../assets/a file.png").line, 6);
    assert_eq!(
        find(RefKind::Mention, "assets/tiles/").target_type,
        TargetType::Dir
    );
    assert_eq!(
        find(RefKind::Mention, "local/x.jpg").target.as_deref(),
        Some("docs/local/x.jpg")
    );
    assert_eq!(
        find(RefKind::Mention, "assets/not-yet.png")
            .target
            .as_deref(),
        Some("assets/not-yet.png")
    );
    assert!(find(RefKind::Mention, "./nope.md").broken);
    let escape = find(RefKind::MdLink, "../../escape.png");
    assert!(escape.broken && escape.target.is_none() && escape.target_type == TargetType::Missing);
    let web = find(RefKind::MdLink, "https://example.net/a.png#note");
    assert_eq!(web.target_type, TargetType::External);
    assert!(!web.broken && web.target.is_none());
    assert_eq!(
        find(RefKind::MdLink, "mailto:test@example.net").target_type,
        TargetType::External
    );
    assert_eq!(
        find(RefKind::HtmlAttr, "/assets/a%20file.png")
            .target
            .as_deref(),
        Some("assets/a file.png")
    );
    assert_eq!(
        find(RefKind::CssUrl, "../assets/tiles/tile.png").target_type,
        TargetType::File
    );
    assert!(index.records().iter().all(|r| !r.raw.contains("ignored")
        && !r.raw.contains("texels/m")
        && !matches!(r.raw.as_str(), "someday/nope.png" | "maybe/" | "Unmade.png")));
    assert_eq!(
        index
            .records()
            .iter()
            .filter(|r| r.target.as_deref() == Some("assets/tiles/tile.png"))
            .count(),
        3
    );
}
#[test]
fn imports_css_html_and_nearest_configured_project_root() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(
        root,
        "repograph.toml",
        include_str!("../../tests/fixtures/references.toml"),
    );
    for p in [
        "library.marker",
        "nested/library.marker",
        "nested/sprite.png",
        "sprite.png",
        "assets/demo.mp4",
        "src/module.ts",
        "src/module.js",
        "src/dir/index.jsx",
        "src/models.json",
    ] {
        put(root, p, "");
    }
    put(
        root,
        "nested/scripts/ui/tile.scene",
        "path=\"lib://sprite.png\"\npath=\"lib://unmade.scene\"",
    );
    put(
        root,
        "src/component.tsx",
        "import { thing } from './module';\nexport * from './dir';\nlet x = require(\"./models\");\nimport('./missing');\nimport(`./module`);\nimport 'package-name';\nimport {\n a, b\n} from './module';\nconst c = <video poster=\"../sprite.png\" src='../assets/demo.mp4' />;\nconst d = <img src={computed} />;\nconst href='not-an-html-attribute';\n",
    );
    put(
        root,
        "src/style.css",
        "a{background: url( ../sprite.png )} b{background:url(\"https://example.com/a.png\")}",
    );
    put(
        root,
        "src/view.html",
        "<a href=\"/assets/\">x</a><img data-src='../sprite.png'>",
    );
    let (_repo, refs) = scan(root);
    let check = |kind, raw: &str, target: Option<&str>, ty| {
        assert!(
            refs.records().iter().any(|r| r.kind == kind
                && r.raw == raw
                && r.target.as_deref() == target
                && r.target_type == ty),
            "{kind:?} {raw}: {:?}",
            refs.records()
        )
    };
    check(
        RefKind::Import,
        "./module",
        Some("src/module.ts"),
        TargetType::File,
    );
    check(
        RefKind::Import,
        "./dir",
        Some("src/dir/index.jsx"),
        TargetType::File,
    );
    check(
        RefKind::Import,
        "./models",
        Some("src/models.json"),
        TargetType::File,
    );
    check(
        RefKind::Import,
        "./missing",
        Some("src/missing"),
        TargetType::Missing,
    );
    assert_eq!(
        refs.records()
            .iter()
            .filter(|r| r.raw == "./module" && r.kind == RefKind::Import)
            .count(),
        3
    );
    assert!(!refs.records().iter().any(|r| matches!(
        r.raw.as_str(),
        "package-name" | "computed" | "not-an-html-attribute"
    )));
    check(
        RefKind::Pattern("library".into()),
        "lib://sprite.png",
        Some("nested/sprite.png"),
        TargetType::File,
    );
    check(
        RefKind::Pattern("library".into()),
        "lib://unmade.scene",
        Some("nested/unmade.scene"),
        TargetType::Missing,
    );
    check(
        RefKind::HtmlAttr,
        "../assets/demo.mp4",
        Some("assets/demo.mp4"),
        TargetType::File,
    );
    check(
        RefKind::HtmlAttr,
        "/assets/",
        Some("assets"),
        TargetType::Dir,
    );
    check(
        RefKind::CssUrl,
        "../sprite.png",
        Some("sprite.png"),
        TargetType::File,
    );
    check(
        RefKind::CssUrl,
        "https://example.com/a.png",
        None,
        TargetType::External,
    );
}
#[test]
fn inbound_exact_via_dir_inside_and_outbound_subtree() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "assets/nested/tile.png", "");
    put(root, "assets/nested/note.md", "[tile](tile.png)");
    put(root, "assets/nested-other/outside.md", "[anchor](#anchor)");
    put(
        root,
        "index.md",
        "[all](assets/) [some](assets/nested/) [one](assets/nested/tile.png)",
    );
    let (repo, index) = scan(root);
    let f = index.query(&repo, "assets/nested/tile.png");
    assert_eq!(
        f.inbound
            .iter()
            .filter(|h| h.how == RefMatch::Exact)
            .count(),
        2
    );
    assert_eq!(
        f.inbound
            .iter()
            .filter(|h| h.how == RefMatch::ViaDir)
            .count(),
        2
    );
    let usage = index.usage("assets/nested/tile.png");
    assert_eq!((usage.inbound, usage.via_dir, usage.used), (2, 2, true));
    let d = index.query(&repo, "assets/nested");
    assert_eq!(d.outbound.len(), 1);
    for (how, n) in [
        (RefMatch::Exact, 1),
        (RefMatch::ViaDir, 1),
        (RefMatch::Inside, 2),
    ] {
        assert_eq!(d.inbound.iter().filter(|h| h.how == how).count(), n);
    }
    assert!(
        d.inbound
            .windows(2)
            .all(|w| (&w[0].reference.from, w[0].reference.line)
                <= (&w[1].reference.from, w[1].reference.line))
    );
}

#[test]
fn punctuation_fragments_are_not_mentions() {
    let dir = tempfile::tempdir().unwrap();
    put(
        dir.path(),
        "lib/source.js",
        "var fragments = [\"/./\", \"/.\", \"/..\", \"/../\", \"./\", \"..\", \"/\"]",
    );
    let (_, refs) = scan(dir.path());
    assert!(refs.records().is_empty(), "{:?}", refs.records());
}

#[test]
fn explicit_root_targets_never_mark_descendants_referenced() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "guide.md", "[root](/) [here](.)");
    put(root, "art/icons/picture.png", "");
    let (repo, refs) = scan(root);
    assert_eq!(
        refs.query(&repo, "")
            .inbound
            .iter()
            .filter(|h| h.how == RefMatch::Exact)
            .count(),
        2
    );
    assert!(refs.query(&repo, "art").inbound.is_empty());
    assert!(
        refs.query(&repo, "art/icons/picture.png")
            .inbound
            .is_empty()
    );
    assert_eq!(refs.usage("art/icons/picture.png").inbound, 0);
}

#[test]
fn package_public_then_package_then_root_and_template_directory_prefix() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(
        root,
        "repograph.toml",
        include_str!("../../tests/fixtures/references.toml"),
    );
    for p in [
        "package.json",
        "pkg/package.json",
        "pkg/public/ui/a.png",
        "pkg/ui/a.png",
        "ui/a.png",
        "public/ui/a.png",
        "pkg/ui/b.png",
        "ui/b.png",
        "ui/c.png",
    ] {
        put(root, p, "");
    }
    put(
        root,
        "pkg/src/x.ts",
        "const assets = ['/ui/a.png', '/ui/b.png', '/ui/c.png'];\nconst dynamic = `/ui/${id}.png`;\nconst joined = `/ui/a.png ${suffix}`;\nimport(`./${name}.js`);\n",
    );
    let (_, index) = scan(root);
    assert_eq!(index.records().len(), 5, "{:?}", index.records());
    for (r, expected) in
        index
            .records()
            .iter()
            .zip(["pkg/public/ui/a.png", "pkg/ui/b.png", "ui/c.png"])
    {
        assert_eq!(r.target.as_deref(), Some(expected));
    }
    assert_eq!(index.records()[3].raw, "/ui/${id}.png");
    assert_eq!(index.records()[3].target.as_deref(), Some("pkg/public/ui"));
    assert_eq!(index.records()[3].target_type, TargetType::Dir);
    assert_eq!(index.records()[4].target.as_deref(), Some("pkg/src"));
}

#[test]
fn patterns_need_a_static_directory_below_the_mapped_root() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "repograph.toml", include_str!("../../tests/fixtures/references.toml"));
    for path in ["app/package.json", "app/public/ui/one.png", "app/src/a/b", "app/library.marker", "app/icons/icon.png"] {
        put(root, path, "");
    }
    put(root, "app/src/math.ts", concat!(
        "/** heading */\n/* note */\n",
        "a/b*c; total/2+s*.41; radius /radius*0.36; n /sides+seed*.41;\n",
        "const bad = ['/*', '/**', '/<T>', '/%s.png', '/${file}.png', '/ui/../*.png'];\n",
        "const mapped = ['lib://*.png', 'lib://%s.png', 'lib://{id}.png'];\n",
    ));
    put(root, "app/src/paths.ts", "const good = ['/ui/*', `/ui/${name}.png`, 'lib://icons/*.png', '/ui/one.png'];");
    let (repo, refs) = scan(root);
    assert!(refs.outbound_file("app/src/math.ts").is_empty(), "{:?}", refs.outbound_file("app/src/math.ts"));
    let usage = refs.usage("app/public/ui/one.png");
    assert_eq!((usage.inbound, usage.via_dir), (1, 2));
    assert_eq!(refs.usage("app/icons/icon.png").via_dir, 1);
    assert!(refs.query(&repo, "app/public").inbound.iter().all(|hit| hit.how == RefMatch::Inside));
}

#[test]
fn quoted_and_bare_patterns_target_the_static_directory_not_a_file() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "art/story/one.png", "");
    put(
        root,
        "docs/guide.md",
        "`art/story/prologue-<鏡號>.jpg` and `art/missing/keyed/<id>.png`\nart/story/engineer-*.png and art/story/{name}.jpg",
    );
    let (_, refs) = scan(root);
    assert_eq!(refs.records().len(), 4, "{:?}", refs.records());
    let missing = &refs.records()[1];
    assert_eq!(missing.raw, "art/missing/keyed/<id>.png");
    assert_eq!(missing.target.as_deref(), Some("art/missing/keyed"));
    assert!(missing.broken);
    for i in [0, 2, 3] {
        assert_eq!(refs.records()[i].target_type, TargetType::Dir);
        assert_eq!(refs.records()[i].target.as_deref(), Some("art/story"));
    }
    assert_eq!(refs.usage("art/story/one.png").via_dir, 3);
    assert!(!refs.usage("art/story/one.png").used);
}
