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

#[test]
fn asset_orphan_classes_choose_only_matching_collapsed_members() {
    use crate::{
        api::{CatalogFile, SetCreateInput},
        assets::{OrphanClass, page},
        hygiene::{HygieneJob, HygieneView},
    };
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    fs::create_dir(root.join("related")).unwrap();
    fs::write(root.join("readme.md"), "[used](cover.png)\n[dir](related/)").unwrap();
    for name in [
        "cover.png",
        "loose.png",
        "member.png",
        "related/side.png",
        "related/single.png",
    ] {
        fs::write(root.join(name), name).unwrap();
    }
    let index = Index::build(root.into(), Settings::inferred(root).unwrap()).unwrap();
    let mut catalog = CatalogFile::default();
    let set = crate::sets::create(
        &index.repo,
        &mut catalog,
        &SetCreateInput {
            title: "One".into(),
            paths: ["cover.png", "member.png", "related/side.png"]
                .map(str::to_owned)
                .to_vec(),
            category: None,
        },
    )
    .unwrap()
    .item;
    catalog.sets.get_mut(&set).unwrap().cover = Some("cover.png".into());
    let view = HygieneView::default();
    let report = HygieneJob::start(index.repo.clone(), index.refs.clone())
        .unwrap()
        .wait()
        .unwrap();
    let query = AssetQuery {
        reference: Some("orphan"),
        ..AssetQuery::default()
    };
    let files = page(&index, &view, &catalog, &query).unwrap();
    assert!(index.refs.usage("cover.png").used);
    assert!(index.refs.usage("related/side.png").via_dir > 0);
    for (class, indirect, expected) in [
        (OrphanClass::Silent, false, ["loose.png", "member.png"]),
        (OrphanClass::Indirect, true, ["related/side.png", "related/single.png"]),
    ] {
        let matches = |path| {
            report.orphans.iter().any(|item| {
                item.path.as_ref() == path && (item.via_dir > 0 || item.ephemeral_refs > 0) == indirect
            })
        };
        for collapse in [false, true] {
            let before = if collapse {
                expected.to_vec()
            } else {
                files.items.iter()
                    .filter(|item| matches(item.path))
                    .map(|item| item.path)
                    .collect::<Vec<_>>()
            };
            let filtered_query = AssetQuery {
                collapse,
                orphan_class: Some(class),
                layout: true,
                ..query
            };
            let after = page(&index, &view, &catalog, &filtered_query).unwrap();
            assert_eq!(after.total, before.len());
            assert_eq!(
                after.items.iter().map(|item| item.path).collect::<Vec<_>>(),
                before
            );
            if collapse {
                let set = after.items.iter().find_map(|item| item.set.as_ref()).unwrap();
                assert_eq!(set.matching_size, Some(1));
                assert_eq!(set.matching_members.as_ref().unwrap().len(), 1);
            }
            assert_eq!(after.layout.unwrap().len(), before.len());
            assert_eq!(after.layout_width.unwrap().len(), before.len());
            let jump = page(
                &index,
                &view,
                &catalog,
                &AssetQuery {
                    offset: 1,
                    limit: 1,
                    path_at: Some(before[1]),
                    layout: false,
                    ..filtered_query
                },
            )
            .unwrap();
            assert_eq!(jump.total, before.len());
            assert_eq!(jump.position, Some(1));
            assert_eq!(jump.items[0].path, before[1]);
            assert!(jump.layout.is_none());
        }
    }
}
