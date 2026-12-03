use crate::{
    assets::AssetQuery, config::Settings, docs::Docs, index::Index, refs::index::RefIndex,
    scan::Repo,
};
use std::fs;
#[test]
fn doc_bytes_headings_and_links_are_one_generation() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    fs::write(
        root.join("a.md"),
        "# 甲 方
[old](old.png)",
    )
    .unwrap();
    let i = Index::build(root.into(), Settings::inferred(root).unwrap()).unwrap();
    fs::write(
        root.join("a.md"),
        "# new
[new](new.png)",
    )
    .unwrap();
    let catalog = crate::api::CatalogFile::default();
    let d = i.doc_detail(&catalog, "empty", "a.md").unwrap();
    assert!(d.markdown.contains("old.png"));
    assert_eq!(d.headings[0].slug, "甲-方");
    assert_eq!(d.links[0].raw, "old.png");
}
#[test]
fn references_and_docs_skip_vanished_entries() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    fs::write(root.join("a.md"), "text").unwrap();
    let r = Repo::scan(root.into(), Settings::inferred(root).unwrap()).unwrap();
    fs::remove_file(root.join("a.md")).unwrap();
    assert!(Docs::scan(&r).unwrap().title("a.md").is_none());
    assert_eq!(RefIndex::scan(&r).unwrap().iter().count(), 0);
}
#[test]
fn asset_defaults_include_noise_and_first_120() {
    let q = AssetQuery::default();
    assert_eq!((q.offset, q.limit, q.include_noise), (0, 120, true));
}
