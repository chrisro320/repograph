use repograph_core::{
    api::{Scope, ZoneRole},
    config::Settings,
    refs::index::RefIndex,
    scan::Repo,
};
use std::{fs, path::Path};
fn put(dir: &Path, p: &str, s: &str) {
    let p = dir.join(p);
    fs::create_dir_all(p.parent().unwrap()).unwrap();
    fs::write(p, s).unwrap();
}
fn pack(id: &str, body: &str) -> String {
    format!("[pack]\nname='{id}'\nlabel='{id}'\ndescription=''\ndetect=[]\n{body}")
}

#[test]
fn project_and_pack_cannot_register_executable_tools() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let declaration = "[tools.local]\npath='/not-an-allowed-program'";
    put(root, "repograph.toml", declaration);
    let error = Settings::load(root, None).unwrap_err();
    assert!(format!("{error:#}").contains("cannot register executable"));
    put(root, "packs/local.toml", &pack("local", declaration));
    put(root, "repograph.toml", "use=['local']");
    let error = Settings::load(root, None).unwrap_err();
    assert!(format!("{error:#}").contains("cannot register executable"));
}

#[test]
fn scan_infers_only_gaps_between_configured_zones() {
    use repograph_core::{
        api::{CatalogFile, Hygiene},
        index::Index,
        overview,
    };
    let d = tempfile::tempdir().unwrap();
    let r = d.path();
    put(
        r,
        "repograph.toml",
        "[zones.new]\npaths=['partial/inner']\nrole='code'\n\
         [zones.root]\npaths=['README.md']\n",
    );
    for p in [
        "New/pic.png",
        "partial/inner/a.png",
        "partial/b.png",
        "README.md",
        "notes.md",
    ] {
        put(r, p, "");
    }
    let i = Index::build(r.into(), Settings::load(r, None).unwrap()).unwrap();
    let owner = |p| i.repo.zone(i.repo.file(p).unwrap().zone).map(|(id, _)| id);
    assert_eq!(owner("New/pic.png"), Some("new-"));
    assert_eq!(owner("partial/inner/a.png"), Some("new"));
    assert_eq!(owner("partial/b.png"), None);
    assert_eq!(owner("README.md"), Some("root"));
    assert_eq!(owner("notes.md"), Some("root-"));
    let h = Hygiene::default();
    let c = CatalogFile::default();
    let view = overview::build(&i, &h, &c, None).unwrap();
    assert_eq!(
        view.zones.iter().map(|z| (z.id, z.inferred)).collect::<Vec<_>>(),
        [
            ("new", false),
            ("root", false),
            ("root-", true),
            ("new-", true),
            ("_unzoned", false),
        ]
    );
    assert_eq!(view.zones[3].role, ZoneRole::Production);
}

#[test]
fn layers_use_project_base_lists_and_whole_keyed_replacement() {
    let repo = tempfile::tempdir().unwrap();
    let ext = tempfile::tempdir().unwrap();
    let r = repo.path();
    let p = ext.path();
    put(
        r,
        ".repograph/packs/alpha.toml",
        &pack("alpha", "[scan]\nnoise_dirs=['shadowed']"),
    );
    put(
        p,
        "packs/alpha.toml",
        &pack(
            "alpha",
            r#"
[scan]
noise_dirs=['first','shared']
[zones.lab]
paths=['hidden']
role='code'
[[taxonomy.assets]]
id='a'
label='A'
note='from pack'
[taxonomy]
max_leaf=8
[[review.fields]]
id='lock'
label='A'
type='bool'
protects=true
"#,
        ),
    );
    put(
        r,
        ".repograph/packs/beta.toml",
        &pack(
            "beta",
            r#"
[scan]
noise_dirs=['second','shared']
[taxonomy]
max_leaf=4
[[taxonomy.assets]]
id='b'
label='B'
"#,
        ),
    );
    put(p, "guide.md", "classification notes");
    put(
        p,
        "external.toml",
        r#"use=['alpha','beta']
[scan]
noise_dirs=['project','shared','project']
exclude=[]
[zones.lab]
paths=['work']
[taxonomy]
guide='guide.md'
max_leaf=1
[[taxonomy.assets]]
id='a'
label='New A'
[[taxonomy.assets]]
id='a/c'
label='Child'
[[review.fields]]
id='lock'
label='New'
type='text'
"#,
    );
    let s = Settings::load(r, Some(&p.join("external.toml"))).unwrap();
    let c = &s.config;
    assert_eq!(
        s.packs.iter().map(|p| p.name.as_str()).collect::<Vec<_>>(),
        ["alpha", "beta"]
    );
    assert_eq!(s.guide.as_deref(), Some("classification notes"));
    assert_eq!(c.taxonomy.max_leaf, Some(1));
    assert_eq!(c.scan.noise_dirs, ["project", "shared", "first", "second"]);
    assert!(c.scan.exclude.is_empty());
    assert!(c.scan.noise_files.contains(&"*.pyc".into()));
    assert_eq!(c.zones["lab"].role, ZoneRole::Experiment);
    assert_eq!(c.zones["lab"].paths, ["work"]);
    let nodes = c.taxonomy.nodes(Scope::Assets);
    assert_eq!(
        nodes.iter().map(|n| n.id.as_str()).collect::<Vec<_>>(),
        ["a", "a/c", "b"]
    );
    assert_eq!((&*nodes[0].label, &*nodes[0].note), ("New A", ""));
    assert!(!c.review.fields[0].protects);
    assert_eq!(c.review.fields[0].protect_label, "New");
}
#[test]
fn project_zones_lead_and_overridden_zones_take_their_project_position() {
    let repo = tempfile::tempdir().unwrap();
    let r = repo.path();
    put(
        r,
        "packs/alpha.toml",
        &pack(
            "alpha",
            "[zones]\nshared={paths=['old']}\nzulu={paths=['z']}\nalpha={paths=['a']}",
        ),
    );
    put(
        r,
        "packs/beta.toml",
        &pack(
            "beta",
            "[zones]\nzulu={paths=['new-z']}\nextra={paths=['e']}",
        ),
    );
    put(
        r,
        "repograph.toml",
        "use=['alpha','beta']\n[zones]\nwork={paths=['w']}\nshared={paths=['new']}\ndocs={paths=['d']}",
    );
    let zones = Settings::load(r, None).unwrap().config.zones;
    assert_eq!(
        zones.keys().map(String::as_str).collect::<Vec<_>>(),
        ["work", "shared", "docs", "zulu", "alpha", "extra"]
    );
    assert_eq!(zones["shared"].paths, ["new"]);
    assert_eq!(zones["zulu"].paths, ["new-z"]);
}
#[test]
fn invalid_categories_rules_identifiers_and_pack_schemas_name_the_offending_key() {
    let t = tempfile::tempdir().unwrap();
    let r = t.path();
    for (text, key) in [
        ("use=['absent']", "absent"),
        ("use=['../escape']", "use"),
        ("[taxonomy]\nassets=[{id='a/b',label='B'}]", "parent"),
        (
            "[taxonomy]\ndocs=[{id='a',label='A'},{id='a',label='Again'}]",
            "duplicate",
        ),
        (
            "[taxonomy]\nassets=[{id='_none',label='Reserved'}]",
            "taxonomy.assets",
        ),
        (
            "[taxonomy]\nassets=[{id='A',label='Upper'}]",
            "taxonomy.assets",
        ),
        (
            "[taxonomy]\ndocs=[{id='x',label='X'}]\nrules=[{scope='assets',glob='**',category='x'}]",
            "taxonomy.rules.category",
        ),
        (
            "[taxonomy]\nrules=[{scope='docs',glob='[',category='x'}]",
            "glob",
        ),
        (
            "[[references.patterns]]\nid='p'\nlabel='P'\nregex='['",
            "regex",
        ),
    ] {
        put(r, "repograph.toml", text);
        let err = format!("{:#}", Settings::load(r, None).unwrap_err());
        assert!(err.contains("repograph.toml") && err.contains(key), "{err}");
    }
    put(r, "packs/a.toml", &pack("a", "[project]\nname='no'"));
    put(r, "repograph.toml", "use=['a']");
    let err = format!("{:#}", Settings::load(r, None).unwrap_err());
    assert!(err.contains("a.toml") && err.contains("project"), "{err}");
}
#[test]
fn pattern_only_extensions_do_not_enable_builtin_extractors_and_slash_defaults_to_repo() {
    let t = tempfile::tempdir().unwrap();
    let r = t.path();
    let cfg = tempfile::tempdir().unwrap();
    put(
        cfg.path(),
        "custom.toml",
        r#"[references]
extensions=['md']
[[references.patterns]]
id='x'
label='X'
regex='x://[^ ]+'
extensions=['notes']
[[references.roots]]
prefix='x://'
base={nearest_ancestor_with='marker',fallback_single=true}
"#,
    );
    put(r, "pkg/marker", "");
    put(r, "pkg/library.png", "");
    put(r, "pkg/public/p.png", "");
    put(r, "p.png", "");
    put(r, "pkg/msg.notes", "[bad](missing.png) x://library.png");
    put(r, "pkg/README.md", "[ok](/p.png)");
    let repo = Repo::scan(
        r.into(),
        Settings::load(r, Some(&cfg.path().join("custom.toml"))).unwrap(),
    )
    .unwrap();
    let refs = RefIndex::scan(&repo).unwrap();
    let p = refs.outbound_file("pkg/msg.notes");
    assert_eq!(p.len(), 1);
    assert_eq!(p[0].target.as_deref(), Some("pkg/library.png"));
    assert_eq!(
        refs.outbound_file("pkg/README.md")[0].target.as_deref(),
        Some("p.png")
    );
}

#[cfg(unix)]
#[test]
fn packs_detection_and_guide_reject_symlink_escapes_but_allow_both_trusted_roots() {
    use std::os::unix::fs::symlink;
    let repo = tempfile::tempdir().unwrap();
    let external = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let (r, e, x) = (repo.path(), external.path(), outside.path());
    let config = e.join("external.toml");
    let rejected = |key: &str| {
        let err = format!("{:#}", Settings::load(r, Some(&config)).unwrap_err());
        assert!(
            err.contains(key) && err.contains("outside the allowed roots"),
            "{err}"
        );
    };
    put(x, "packs/local.toml", &pack("local", ""));
    put(e, "external.toml", "use=['local']");
    symlink(x.join("packs"), r.join("packs")).unwrap();
    let scanned = Repo::scan(r.into(), Settings::inferred(r).unwrap()).unwrap();
    let err = format!(
        "{:#}",
        repograph_core::config::suggested_packs(&scanned).unwrap_err()
    );
    assert!(
        err.contains("pack.detect") && err.contains("outside the allowed roots"),
        "{err}"
    );
    fs::create_dir(e.join("packs")).unwrap();
    symlink(x.join("packs/local.toml"), e.join("packs/local.toml")).unwrap();
    rejected("use");
    fs::remove_file(e.join("packs/local.toml")).unwrap();
    put(r, "local.toml", &pack("local", ""));
    symlink(r.join("local.toml"), e.join("packs/local.toml")).unwrap();
    put(
        e,
        "external.toml",
        "use=['local']\n[taxonomy]\nguide='notes'",
    );
    put(x, "secret", "not a guide");
    symlink(x.join("secret"), e.join("notes")).unwrap();
    rejected("taxonomy.guide");
    fs::remove_file(e.join("notes")).unwrap();
    fs::create_dir(e.join("notes")).unwrap();
    let err = format!("{:#}", Settings::load(r, Some(&config)).unwrap_err());
    assert!(
        err.contains("taxonomy.guide") && err.contains("regular file"),
        "{err}"
    );
    fs::remove_dir(e.join("notes")).unwrap();
    put(r, "guide", "allowed");
    symlink(r.join("guide"), e.join("notes")).unwrap();
    let settings = Settings::load(r, Some(&config)).unwrap();
    assert_eq!(settings.guide.as_deref(), Some("allowed"));
    assert_eq!(settings.packs[0].name, "local");
    symlink(&config, r.join("repograph.toml")).unwrap();
    let err = format!("{:#}", Settings::load(r, None).unwrap_err());
    assert!(
        err.contains("config") && err.contains("outside the allowed roots"),
        "{err}"
    );
}

#[test]
fn glob_length_and_count_limits_fail_with_the_declaring_key() {
    let d = tempfile::tempdir().unwrap();
    for (config, key) in [
        (
            format!(
                "[taxonomy]\nrules=[{{scope='assets',category='x',glob='{}'}}]",
                "?".repeat(4097)
            ),
            "taxonomy.rules.glob",
        ),
        (
            format!(
                "[[units]]\nid='x'\nlabel='X'\nmanifest='index'\nroots=[{}]",
                "'*',".repeat(1025)
            ),
            "units.roots",
        ),
    ] {
        put(d.path(), "repograph.toml", &config);
        let err = format!("{:#}", Settings::load(d.path(), None).unwrap_err());
        assert!(err.contains(key) && err.contains("glob"), "{err}");
    }
}

#[test]
fn project_child_override_can_precede_its_pack_parent_and_leads_its_siblings() {
    use repograph_core::{api::CatalogFile, classify, index::Index};
    let d = tempfile::tempdir().unwrap();
    let r = d.path();
    put(
        r,
        "packs/tree.toml",
        &pack(
            "tree",
            "[taxonomy]\nassets=[{id='art',label='Art'},{id='art/other',label='Other'},{id='art/lead',label='Old'}]",
        ),
    );
    put(
        r,
        "repograph.toml",
        "use=['tree']\n[taxonomy]\nassets=[{id='art/lead',label='Leading'},{id='local',label='Local'}]",
    );
    let i = Index::build(r.into(), Settings::load(r, None).unwrap()).unwrap();
    let c = CatalogFile::default();
    let batch = classify::pending(&i, &c, Scope::Assets, &[], 0, 1).unwrap();
    assert_eq!(
        batch
            .taxonomy
            .iter()
            .map(|n| n.id.as_str())
            .collect::<Vec<_>>(),
        ["local", "art", "art/lead", "art/other"]
    );
    let tree = i.taxonomy(&c);
    assert_eq!(tree.assets[0].node.id, "local");
    assert_eq!(tree.assets[1].children[0].node.label, "Leading");
    assert_eq!(tree.assets[1].children[1].node.id, "art/other");
}
