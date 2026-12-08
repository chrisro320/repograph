use repograph_core::{config::{PackCandidate, Settings, pack_catalog}, scan::Repo};
use std::{fs, path::Path, process::Command};

fn put(root: &Path, path: &str, content: &str) {
    let path = root.join(path);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, content).unwrap();
}

fn manifest(root: &Path, detect: &str) {
    put(root, "packs/custom.toml", &format!("[pack]\nname='custom'\nlabel='label'\ndescription=''\ndetect={detect}"));
}

fn scan(root: &Path) -> Repo {
    Repo::scan(root.into(), Settings::load(root, None).unwrap()).unwrap()
}

fn candidate(root: &Path, name: &str) -> PackCandidate {
    pack_catalog(&scan(root)).unwrap().into_iter().find(|c| c.info.name == name).unwrap()
}

#[test]
fn legacy_lists_match_any_basename_or_repo_relative_path_or_glob() {
    let dir = tempfile::tempdir().unwrap();
    let r = dir.path();
    put(r, "deep/a/marker", "");
    put(r, "deep/b/layout12.dat", "");
    for (detect, expected) in [
        ("['absent', 'marker']", Some(("marker", "deep/a/marker"))),
        ("['a/marker']", None),
        ("['deep/a/marker']", Some(("deep/a/marker", "deep/a/marker"))),
        ("['deep/*.dat']", None),
        ("['deep/**/layout[0-9]?.{dat,xml}']", Some(("deep/**/layout[0-9]?.{dat,xml}", "deep/b/layout12.dat"))),
        ("['layout*.dat']", Some(("layout*.dat", "deep/b/layout12.dat"))),
        ("[]", None),
        ("['']", None),
    ] {
        manifest(r, detect);
        let p = candidate(r, "custom");
        assert_eq!(p.detected, expected.is_some(), "{detect}");
        assert_eq!(p.evidence.len(), usize::from(expected.is_some()));
        if let Some((m, path)) = expected {
            let e = &p.evidence[0];
            assert_eq!((e.rule, e.condition, e.marker.as_str(), e.path.as_str()), (None, "marker", m, path));
        }
    }
}

#[test]
fn compound_evidence_comes_from_one_complete_non_vetoed_directory() {
    let dir = tempfile::tempdir().unwrap();
    let r = dir.path();
    manifest(r, "{ rules = [{all=['/global']}, {all=['manifest','layout'], any=['*.widget','*.theme'], not=['disabled'], scope='directory'}] }");
    for f in ["a/manifest", "a/layout", "b/file.theme", "c/manifest", "c/layout", "c/file.widget", "c/disabled", "d/global"] { put(r, f, ""); }
    assert!(!candidate(r, "custom").detected);
    put(r, "a/file.widget", "");
    let p = candidate(r, "custom");
    let hits: Vec<_> = p.evidence.iter().map(|e| (e.rule, e.condition, e.marker.as_str(), e.path.as_str())).collect();
    assert_eq!(hits, [(Some(1), "all", "manifest", "a/manifest"), (Some(1), "all", "layout", "a/layout"), (Some(1), "any", "*.widget", "a/file.widget")]);
    put(r, "global", "");
    assert_eq!(candidate(r, "custom").evidence[0].rule, Some(0));
    manifest(r, "{ rules = [{all=['manifest','layout','/global','*.theme'], not=['disabled']}] }");
    assert!(!candidate(r, "custom").detected);
    fs::remove_file(r.join("c/disabled")).unwrap();
    let p = candidate(r, "custom");
    assert!(p.detected);
    assert_eq!(p.evidence.len(), 3);
}

#[test]
fn malformed_compound_conditions_are_rejected_before_pack_activation() {
    let dir = tempfile::tempdir().unwrap();
    let r = dir.path();
    let too_long = "x".repeat(4097);
    let too_many = vec!["'a'"; 1024].join(",");
    for detect in ["{}", "{rules=[]}", "{rules=[{not=['x']}]}", "{rules=[{all='x'}]}", "{rules=[{any=['x'], typo=true}]}", "{rules=[{any=['x'],scope='tree'}]}", "{rules=[{all=['']}]}", "{rules=[{all=['../x']}]}", "{rules=[{any=['[bad']}]}", &format!("{{rules=[{{all=['{too_long}']}}]}}"), &format!("{{rules=[{{any=[{too_many}]}},{{all=['b']}}]}}") ] {
        manifest(r, detect);
        assert!(pack_catalog(&scan(r)).is_err(), "{detect}");
        put(r, "repograph.toml", "use=['custom']");
        assert!(Settings::load(r, None).is_err(), "{detect}");
        fs::remove_file(r.join("repograph.toml")).unwrap();
    }
}

#[test]
fn typescript_alone_is_not_a_design_system_and_a_single_crate_is_not_a_workspace() {
    let dir = tempfile::tempdir().unwrap();
    let r = dir.path();
    for f in ["ui/tsconfig.json", "Cargo.toml", "Cargo.lock", "src/main.rs"] { put(r, f, ""); }
    assert!(!candidate(r, "frontend-design-system").detected);
    assert!(!candidate(r, "polyglot-monorepo").detected);
    put(r, "ui/.storybook/main.js", "");
    put(r, "member/Cargo.toml", "");
    assert!(candidate(r, "frontend-design-system").detected);
    assert!(candidate(r, "polyglot-monorepo").detected);
}

#[test]
fn ignore_rules_cannot_trigger_or_veto_even_if_inventory_includes_ignored_files() {
    for git in [false, true] {
        let dir = tempfile::tempdir().unwrap();
        let r = dir.path();
        if git {
            assert!(Command::new("git").current_dir(r).args(["init", "-q"]).status().unwrap().success());
            put(r, ".git/info/exclude", "locally-ignored/\n");
            put(r, "locally-ignored/marker", "");
        }
        put(r, "repograph.toml", "[scan]\ngitignore=false");
        put(r, ".gitignore", "generated/\n");
        put(r, "generated/disabled", "");
        put(r, "sub/.gitignore", "cache/\n");
        put(r, "sub/cache/marker", "");
        manifest(r, "{rules=[{any=['marker'],not=['disabled']}]}");
        assert!(scan(r).file("sub/cache/marker").is_some());
        assert!(!candidate(r, "custom").detected);
        put(r, "src/marker", "");
        assert_eq!(candidate(r, "custom").evidence[0].path, "src/marker");
    }
}
