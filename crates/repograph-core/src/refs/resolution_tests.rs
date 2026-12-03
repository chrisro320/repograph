use super::index::RefIndex;
use crate::{
    api::{RefKind, TargetType},
    config::Settings,
    scan::Repo,
};
use std::{fs, path::Path};
fn fixture(files: &[(&str, &str)]) -> RefIndex {
    let d = tempfile::tempdir().unwrap();
    for (p, t) in files {
        let dest = d.path().join(Path::new(p));
        fs::create_dir_all(dest.parent().unwrap()).unwrap();
        fs::write(dest, t).unwrap();
    }
    let repo = Repo::scan(d.path().into(), Settings::load(d.path(), None).unwrap()).unwrap();
    RefIndex::scan(&repo).unwrap()
}
#[test]
fn mentions_try_ancestors_nearest_first() {
    let r = fixture(&[
        ("pkg/tools/note.md", "`tools/note.md` and `ref/concept.jpg`"),
        ("pkg/ref/concept.jpg", ""),
        ("ref/concept.jpg", ""),
    ]);
    assert_eq!(r.records()[0].target.as_deref(), Some("pkg/tools/note.md"));
    assert_eq!(
        r.records()[1].target.as_deref(),
        Some("pkg/ref/concept.jpg")
    );
}
#[test]
fn import_probes_append_to_dotted_stem_after_query() {
    let r = fixture(&[
        (
            "src/main.ts",
            "import Worker from './terrain.worker?worker';",
        ),
        ("src/terrain.worker.ts", ""),
    ]);
    assert_eq!(r.records()[0].kind, RefKind::Import);
    assert_eq!(
        r.records()[0].target.as_deref(),
        Some("src/terrain.worker.ts")
    );
}
#[test]
fn pattern_punctuation_project_fallback_and_printf_directory() {
    let r = fixture(&[
        (
            "repograph.toml",
            include_str!("../../tests/fixtures/references.toml"),
        ),
        ("library/library.marker", ""),
        ("library/addons/x/plugin.cfg", ""),
        ("library/assets/a.png", ""),
        (
            "docs/levels.md",
            "`lib://library.marker.` `lib://assets/,` `lib://...` `lib://,` `lib://addons/%s/plugin.cfg`",
        ),
    ]);
    assert_eq!(r.records().len(), 3, "{:?}", r.records());
    assert_eq!(
        r.records()[0].target.as_deref(),
        Some("library/library.marker")
    );
    assert_eq!(r.records()[1].target.as_deref(), Some("library/assets"));
    assert_eq!(r.records()[2].target.as_deref(), Some("library/addons"));
    assert_eq!(r.records()[2].target_type, TargetType::Dir);
    let none = fixture(&[
        (
            "repograph.toml",
            include_str!("../../tests/fixtures/references.toml"),
        ),
        ("a/library.marker", ""),
        ("b/library.marker", ""),
        ("docs/readme.md", "`lib://foo.png`"),
    ]);
    assert!(!none.records()[0].broken && none.records()[0].target.is_none());
}
#[test]
fn mention_charset_and_cjk_punctuation() {
    let r = fixture(&[
        ("art/a.png", ""),
        (
            "guide.md",
            "`art/a.png，` `[b][u]$1[/u][/b]\\n` `art/a=b.png` `art/$1.png` `art/a;b.png` `art/[x].png` `art/a:b.png` `art/absent.png`",
        ),
    ]);
    assert_eq!(r.records().len(), 2, "{:?}", r.records());
    assert_eq!(r.records()[0].target.as_deref(), Some("art/a.png"));
    assert!(r.records()[1].broken);
}
#[test]
fn excluded_but_existing_dependency_is_external() {
    let r = fixture(&[
        ("app/node_modules/a/a.js", ""),
        ("guide.md", "[dependency](/app/node_modules/a/a.js)"),
    ]);
    assert_eq!(r.records().len(), 1);
    assert_eq!(r.records()[0].target_type, TargetType::External);
    assert!(r.records()[0].target.is_none() && !r.records()[0].broken);
}
#[test]
fn configured_patterns_resolve_queries_percent_encoding_and_fragments() {
    let index = fixture(&[
        (
            "repograph.toml",
            "[[references.patterns]]\nid='asset'\nlabel='Asset'\nregex='asset://[^` ]+'\n[[references.roots]]\nprefix='asset://'\nbase={nearest_ancestor_with='marker'}",
        ),
        ("marker", ""),
        ("images/two words.png", ""),
        (
            "guide.md",
            "`asset://images/two%20words.png?size=1#caption`",
        ),
    ]);
    let hit = &index.records()[0];
    assert_eq!(hit.target.as_deref(), Some("images/two words.png"));
    assert_eq!(hit.anchor.as_deref(), Some("caption"));
}

#[test]
fn slash_subprefix_falls_back_to_full_repo_path_and_relative_prefix_can_target_base() {
    let index = fixture(&[
        (
            "repograph.toml",
            "[references]\nextensions=['md']\n[[references.roots]]\nprefix='/static/'\nbase={nearest_ancestor_with='marker'}\ntry=['public']\n[[references.roots]]\nprefix='local/'\nbase={nearest_ancestor_with='marker'}",
        ),
        ("pkg/marker", ""),
        ("pkg/public/first.png", ""),
        ("static/second.png", ""),
        (
            "pkg/guide.md",
            "[first](/static/first.png) [second](/static/second.png) [dir](local/)",
        ),
    ]);
    let targets: Vec<_> = index
        .outbound_file("pkg/guide.md")
        .iter()
        .map(|r| r.target.as_deref())
        .collect();
    assert_eq!(
        targets,
        [
            Some("pkg/public/first.png"),
            Some("static/second.png"),
            Some("pkg")
        ]
    );
}

#[test]
fn root_prefix_is_selected_after_decoding_but_encoded_delimiters_stay_in_the_path() {
    let refs = fixture(&[
        (
            "repograph.toml",
            "[references]\nextensions=['md']\n[[references.roots]]\nprefix='/'\nbase={nearest_ancestor_with='marker'}\ntry=['public']\n[[references.roots]]\nprefix='asset://'\nbase={nearest_ancestor_with='marker'}\ntry=['public']",
        ),
        ("pkg/marker", ""),
        ("icon.png", ""),
        ("pkg/public/icon.png", ""),
        ("pkg/public/a#.png", ""),
        (
            "pkg/note.md",
            "[literal](/icon.png)\n[encoded](%2Ficon.png?size=1#image)\n[scheme](asset%3A%2F%2Fa%23.png)\n`%2Ficon.png`",
        ),
    ]);
    let hits = refs.outbound_file("pkg/note.md");
    assert_eq!(
        hits.iter().map(|r| r.target.as_deref()).collect::<Vec<_>>(),
        [
            Some("pkg/public/icon.png"),
            Some("pkg/public/icon.png"),
            Some("pkg/public/a#.png"),
            Some("pkg/public/icon.png")
        ]
    );
    assert_eq!(hits[1].anchor.as_deref(), Some("image"));
}
