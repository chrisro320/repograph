use repograph_core::{api::CatalogFile, config::Settings, hygiene::HygieneView, index::Index};
use serde_json::{Value, json};
use std::fs;
#[test]
fn deepest_unit_owns_every_member_type_order_breaks_ties_and_first_matching_group_wins() {
    let d = tempfile::tempdir().unwrap();
    let r = d.path();
    let config = r#"
[[units]]
id='collection'
label='Collections'
roots=['work/*','work/*/nested/*','archive/*']
manifest='index.md'
title='frontmatter:title'
status='frontmatter:status'
[[units.groups]]
id='archived'
label='Archive'
under='archive'
[[units.groups]]
id='active'
label='Active'
status=['open']
[units.status_labels]
open='In progress'
[[units]]
id='bundle'
label='Bundles'
roots=['work/*','extras/*']
manifest='index.md'
title='h1'
status='frontmatter:status'
"#;
    fs::write(r.join("repograph.toml"), config).unwrap();
    for (p, content) in [
        (
            "work/one/index.md",
            "---\ntitle: 'Outer: title'\nstatus: open\n---\n# Body\n[Notes](nested/two/a.md) · [Read again](nested/two/a.md)",
        ),
        ("work/one/video.mp4", "film"),
        (
            "work/one/nested/two/index.md",
            "# Not frontmatter\nstatus: open",
        ),
        ("work/one/nested/two/a.md", "# A"),
        ("work/one/nested/two/raw.txt", "details"),
        ("archive/old/index.md", "---\nstatus: open\n---\n"),
        ("extras/b/index.md", "# H1 title"),
        ("work/absent/raw.txt", "not a unit"),
    ] {
        let p = r.join(p);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, content).unwrap();
    }
    let i = Index::build(r.into(), Settings::load(r, None).unwrap()).unwrap();
    let list = serde_json::to_value(i.unit_list()).unwrap();
    let t = &list["types"][0];
    let groups = t["groups"].as_array().unwrap();
    assert_eq!(
        groups
            .iter()
            .map(|g| g["id"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["active", "archived", "other"]
    );
    let a = &groups[0]["units"][0];
    assert_eq!(a["id"], "work/one");
    assert_eq!(a["title"], "Outer: title");
    assert_eq!(a["status_label"], "In progress");
    assert_eq!(
        (a["docs"].as_u64(), a["media"].as_u64(), a["files"].as_u64()),
        (Some(1), Some(1), Some(2))
    );
    assert_eq!(groups[1]["units"][0]["id"], "archive/old");
    assert_eq!(groups[2]["units"][0]["title"], "two");
    assert_eq!(groups[2]["units"][0]["status"], Value::Null);
    let bundles = &list["types"][1]["groups"][0]["units"];
    assert_eq!(bundles.as_array().unwrap().len(), 1);
    assert_eq!(bundles[0]["title"], "H1 title");
    let mut c = CatalogFile::default();
    let cited = c.docs.entry("work/one/nested/two/a.md".into()).or_default();
    cited.maturity = Some(repograph_core::api::Maturity::Settled);
    cited.replaced_by = Some("extras/b/index.md".into());
    let h = HygieneView::default();
    let outer = serde_json::to_value(i.unit_detail(&c, &h, "collection", "work/one").unwrap()).unwrap();
    let links = outer["linked_docs"].as_array().unwrap();
    assert_eq!(links.len(), 1);
    assert_eq!(links[0]["path"], "work/one/nested/two/a.md");
    assert_eq!(links[0]["maturity"], "settled");
    assert_eq!(links[0]["replaced_by"], json!({"path":"extras/b/index.md","title":"H1 title"}));
    let detail = serde_json::to_value(
        i.unit_detail(&c, &h, "collection", "work/one/nested/two")
            .unwrap(),
    )
    .unwrap();
    assert_eq!(detail["files"], 3);
    assert_eq!(detail["manifest"], "work/one/nested/two/index.md");
    assert_eq!(detail["docs"][0]["unit"]["id"], "work/one/nested/two");
    assert_eq!(detail["docs"][1]["maturity"], Value::Null);
    assert_eq!(
        detail["other"],
        json!([{"path":"work/one/nested/two/raw.txt","size":7}])
    );
    assert!(i.unit_detail(&c, &h, "bundle", "work/one").is_err());
}

#[test]
fn manifest_metadata_uses_only_the_first_64_kib_of_text() {
    let d = tempfile::tempdir().unwrap();
    let r = d.path();
    let mut config = String::new();
    for (id, file) in [("cached", "index.md"), ("plain", "index.txt")] {
        config.push_str(&format!("[[units]]\nid='{id}'\nlabel='{id}'\nroots=['{id}/*']\nmanifest='{file}'\ntitle='h1'\nstatus='frontmatter:status'\n"));
        for (name, bytes) in [
            (
                "binary",
                b"---\nstatus: active\n---\n# Not text\n\xff".to_vec(),
            ),
            ("nul-byte", b"---\nstatus: active\n---\n# Not text\n\0".to_vec()),
            (
                "late",
                format!(
                    "---\nstatus: active\n{}\n---\n# Beyond the limit",
                    "x".repeat(65536)
                )
                .into_bytes(),
            ),
            (
                "valid",
                format!(
                    "# Early heading\n{}文",
                    "x".repeat(65535 - "# Early heading\n".len())
                )
                .into_bytes(),
            ),
        ] {
            let dir = r.join(id).join(name);
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join(file), bytes).unwrap();
        }
    }
    fs::write(r.join("repograph.toml"), config).unwrap();
    let i = Index::build(r.into(), Settings::load(r, None).unwrap()).unwrap();
    let list = serde_json::to_value(i.unit_list()).unwrap();
    for ty in list["types"].as_array().unwrap() {
        let units = ty["groups"][0]["units"].as_array().unwrap();
        assert_eq!(units.len(), 4);
        for (u, title) in units.iter().zip(["binary", "late", "nul-byte", "Early heading"]) {
            assert_eq!(u["title"], title);
            assert_eq!(u["status"], Value::Null);
        }
    }
}
