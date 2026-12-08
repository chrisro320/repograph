use repograph_core::{api::{AgentPolicy, GitFileState, ZoneRole}, config::Settings, scan::Repo};
use std::{fs, path::Path, process::Command};

fn put(root: &Path, rel: &str, text: &str) {
    let p = root.join(rel);
    fs::create_dir_all(p.parent().unwrap()).unwrap();
    fs::write(p, text).unwrap();
}

fn scan(root: &Path) -> Repo {
    Repo::scan(root.into(), Settings::load(root, None).unwrap()).unwrap()
}

#[test]
fn layered_rules_prune_non_git_trees_without_reincluding_excluded_parents() {
    let d = tempfile::tempdir().unwrap();
    let r = d.path();
    put(r, ".gitignore", "*.log\nsilent/\n!silent/readme.md\n/root-only\n");
    put(r, "north/.gitignore", "!keep.log\n*.csv\n/local\n");
    put(r, "north/.ignore", "!keep.csv\n");
    for p in ["error.log", "north/keep.log", "north/keep.csv", "north/no.csv", "north/local", "north/deep/local", "north/root-only", "root-only", "silent/readme.md", "excluded/keep.log"] { put(r, p, ""); }
    put(r, "repograph.toml", "[scan]\nexclude=['excluded']");
    let repo = scan(r);
    for p in ["error.log", "north/no.csv", "north/local", "silent/readme.md", "root-only", "excluded/keep.log"] { assert!(repo.file(p).is_none(), "{p}"); }
    assert!(!repo.dirs.contains_key("silent"));
    for p in ["north/keep.log", "north/keep.csv", "north/deep/local", "north/root-only"] { assert!(!repo.file(p).unwrap().git_ignored, "{p}"); }
    put(r, "repograph.toml", "[scan]\ngitignore=false\nexclude=['excluded']");
    let included = scan(r);
    assert!(included.file("north/no.csv").unwrap().git_ignored);
    assert!(included.file("silent/readme.md").unwrap().git_ignored);
    assert!(included.file("excluded/keep.log").is_none());
}

#[test]
fn tracked_files_survive_ignored_parents_and_info_exclude_is_lower_priority() {
    let d = tempfile::tempdir().unwrap();
    let r = d.path();
    let git = |args: &[&str]| assert!(Command::new("git").current_dir(r).args(args).status().unwrap().success());
    git(&["init", "-q"]);
    put(r, "bucket/nested/tracked.md", "");
    git(&["add", "bucket/nested/tracked.md"]);
    put(r, ".git/info/exclude", "bucket/\n*.tmp\n");
    put(r, ".gitignore", "!kept.tmp\n");
    for p in ["bucket/nested/discard.md", "discard.tmp", "kept.tmp"] { put(r, p, ""); }
    let repo = scan(r);
    let tracked = repo.file("bucket/nested/tracked.md").unwrap();
    assert_eq!(tracked.git, Some(GitFileState::Tracked));
    assert!(!tracked.git_ignored && !tracked.noise);
    assert!(repo.file("bucket/nested/discard.md").is_none());
    assert!(repo.file("discard.tmp").is_none());
    assert!(repo.file("kept.tmp").is_some());
}

#[test]
fn fallback_negation_disable_and_cache_tags() {
    let d = tempfile::tempdir().unwrap();
    let r = d.path();
    put(r, "nested/node_modules/pkg/content.md", "");
    put(r, "heap/CACHEDIR.TAG", "Signature: 8a477f597d28d172789f06886806bc55\nadditional metadata");
    put(r, "heap/data", "");
    put(r, "ordinary/CACHEDIR.TAG", "not a cache tag");
    put(r, "ordinary/data", "");
    put(r, ".ignore", "!nested/node_modules/\n");
    put(r, "build/ignored", "");
    let repo = scan(r);
    assert!(repo.file("nested/node_modules/pkg/content.md").is_some());
    assert!(repo.file("build/ignored").is_none());
    assert!(!repo.dirs.contains_key("heap"));
    assert!(repo.file("ordinary/data").is_some());
    put(r, "repograph.toml", "[scan]\ndefault_ignores=false");
    let repo = scan(r);
    assert!(repo.file("build/ignored").is_some());
    assert!(repo.file("heap/data").is_none());
}

#[test]
fn inferred_roles_follow_evidence_and_explicit_zones_win() {
    let d = tempfile::tempdir().unwrap();
    let r = d.path();
    put(r, "repograph.toml", "[zones.mine]\npaths=['.kept']\nrole='archive'\n[kinds]\nbook='doc'\n[infer]\ncode_markers=['seed']\nephemeral_dirs=['explicit']");
    for p in [".cache/work.md", ".kept/notes.md", "src/deep/a.book", "src/b.md", "src/c.json", "docs/render.png", "old/f.rs", "compiled/seed", "compiled/story.md", "mixed/code.rs", "mixed/data.json", "explicit/core.rs"] { put(r, p, ""); }
    let repo = scan(r);
    let zone = |p| repo.zone(repo.file(p).unwrap().zone).unwrap().1;
    assert_eq!((zone(".cache/work.md").role, zone(".cache/work.md").agent_policy), (ZoneRole::Ephemeral, AgentPolicy::IgnoreByDefault));
    for (p, role) in [(".kept/notes.md", ZoneRole::Archive), ("src/b.md", ZoneRole::Canonical), ("docs/render.png", ZoneRole::Production), ("old/f.rs", ZoneRole::Code), ("compiled/story.md", ZoneRole::Code), ("mixed/data.json", ZoneRole::Experiment), ("explicit/core.rs", ZoneRole::Ephemeral)] { assert_eq!(zone(p).role, role, "{p}"); }
}

#[test]
fn declarations_reach_ignored_descendants_without_including_their_siblings() {
    let d = tempfile::tempdir().unwrap();
    let r = d.path();
    put(r, ".gitignore", "island/\nhide/\n");
    put(r, ".ignore", "\n# user rule\nhide/\n");
    put(r, "repograph.toml", "[scan]\ninclude=['island/*/selected/*.md']\nexclude=['forbidden']\n[zones.trusted]\npaths=['island/shelf']\nrole='canonical'");
    for p in ["island/shelf/deep/note.md", "island/shelf/forbidden/data", "island/a/selected/yes.md", "island/a/selected/no.json", "island/b/not-selected.md", "hide/value"] { put(r, p, ""); }
    let repo = scan(r);
    for p in ["island/shelf/deep/note.md", "island/a/selected/yes.md"] {
        let f = repo.file(p).unwrap();
        assert!(f.git_ignored && !f.noise, "{p}");
    }
    for p in ["island/shelf/forbidden/data", "island/a/selected/no.json", "island/b/not-selected.md", "hide/value"] { assert!(repo.file(p).is_none(), "{p}"); }
    assert!(!repo.dirs.contains_key("island/b"));
    let skipped = serde_json::to_value(&repo.ignored_dirs).unwrap();
    assert_eq!(skipped, serde_json::json!([{"path":"hide","source":".ignore","line":3}]));
}

#[test]
fn tracked_dot_configuration_is_visible_but_untracked_dot_configuration_is_noise() {
    let d = tempfile::tempdir().unwrap();
    let r = d.path();
    for p in [".tracked/flows/one.yml", ".local/flows/one.yml"] { put(r, p, ""); }
    for args in [&["init", "-q"][..], &["add", ".tracked"]] {
        assert!(Command::new("git").current_dir(r).args(args).status().unwrap().success());
    }
    let repo = scan(r);
    for (p, role, noise) in [(".tracked/flows/one.yml", ZoneRole::Tool, false), (".local/flows/one.yml", ZoneRole::Ephemeral, true)] {
        let f = repo.file(p).unwrap();
        assert_eq!((repo.zone(f.zone).unwrap().1.role, f.noise), (role, noise));
    }
}
