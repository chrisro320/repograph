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
    let repo = Repo::scan(d.path().into(), Settings::inferred(d.path()).unwrap()).unwrap();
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
fn import_probes_append_to_dotted_stem_after_vite_query() {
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
fn godot_punctuation_project_fallback_and_printf_directory() {
    let r = fixture(&[
        ("godot/project.godot", ""),
        ("godot/addons/x/plugin.cfg", ""),
        ("godot/assets/a.png", ""),
        (
            "docs/levels.md",
            "`res://project.godot.` `res://assets/,` `res://...` `res://,` `res://addons/%s/plugin.cfg`",
        ),
    ]);
    assert_eq!(r.records().len(), 3, "{:?}", r.records());
    assert_eq!(
        r.records()[0].target.as_deref(),
        Some("godot/project.godot")
    );
    assert_eq!(r.records()[1].target.as_deref(), Some("godot/assets"));
    assert_eq!(r.records()[2].target.as_deref(), Some("godot/addons"));
    assert_eq!(r.records()[2].target_type, TargetType::Dir);
    let none = fixture(&[
        ("a/project.godot", ""),
        ("b/project.godot", ""),
        ("docs/readme.md", "`res://foo.png`"),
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
