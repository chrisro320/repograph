use std::{
    fs,
    path::Path,
    process::{Command, Output},
};

use serde_json::Value;
use tempfile::tempdir;

fn command(cwd: &Path) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_repograph"));
    command.env("REPOGRAPH_LANG", "zh-TW")
        .env_remove("LC_ALL").env_remove("LC_MESSAGES").env_remove("LANG")
        .current_dir(cwd);
    command
}
fn run(cwd: &Path, args: &[&str]) -> Output {
    command(cwd).args(args).output().unwrap()
}
fn success(out: Output) -> String {
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8(out.stdout).unwrap()
}
fn json(out: Output) -> Value {
    serde_json::from_str(&success(out)).unwrap()
}

#[test]
fn english_environment_uses_singular_and_plural_counts() {
    let repo = tempdir().unwrap();
    let root = repo.path();
    fs::write(root.join("one.txt"), "one").unwrap();
    let output = success(command(root).env("REPOGRAPH_LANG", "en").args(["tree"]).output().unwrap());
    assert!(output.contains("1 file"), "{output}");
    assert!(!output.contains("1 files"), "{output}");
    fs::write(root.join("two.txt"), "two").unwrap();
    fs::write(root.join("three.txt"), "three").unwrap();
    let output = success(command(root).env("REPOGRAPH_LANG", "en").args(["tree"]).output().unwrap());
    assert!(output.contains("3 files"), "{output}");
}

#[test]
fn external_catalog_lifecycle_with_optional_repo_argument() {
    let repo = tempdir().unwrap();
    let other = tempdir().unwrap();
    let catalog = other.path().join("state/catalog.json");
    let catalog = catalog.to_str().unwrap();
    let root = repo.path();
    fs::write(
        root.join("repograph.toml"),
        "[[taxonomy.assets]]\nid='ui'\nlabel='UI'\n",
    )
    .unwrap();
    let path = root.to_str().unwrap();
    let empty = json(run(
        root,
        &["catalog", "list", "--catalog", catalog, "--json"],
    ));
    assert_eq!(
        empty,
        serde_json::json!({"version":3, "planned":[], "assets":{}, "docs":{}, "sets":{}})
    );
    assert!(!Path::new(catalog).exists());
    let id = success(run(
        root,
        &[
            "--catalog",
            catalog,
            "catalog",
            "add",
            "--title",
            "Orange tile",
            "--target",
            "art/tile.png",
            "--category",
            "ui",
            "--priority",
            "high",
            "--prompt",
            "orange square",
            "--used-in",
            "HUD",
        ],
    ));
    let id = id.trim();
    assert_eq!(id.len(), 11);
    assert!(id.starts_with("pl-"));
    success(run(
        root,
        &[
            "catalog",
            "set-status",
            id,
            "in_review",
            "--note",
            "Await a file",
            "--catalog",
            catalog,
        ],
    ));
    let before = json(run(
        root,
        &[
            "catalog",
            "list",
            "--status",
            "in_review",
            "--catalog",
            catalog,
            "--json",
        ],
    ));
    let item = &before["planned"][0];
    assert_eq!(item["fulfilled"], false);
    assert_eq!(item["used_in_hint"], "HUD");
    assert_eq!(item["prompt_brief"], "orange square");
    assert_eq!(item["priority"], "high");
    assert_eq!(item["note"], "Await a file");
    fs::create_dir(root.join("art")).unwrap();
    fs::write(root.join("art/tile.png"), "tile").unwrap();
    success(run(
        other.path(),
        &[
            "catalog",
            "set-status",
            path,
            "art/tile.png",
            "approved",
            "--note",
            "Use this",
            "--catalog",
            catalog,
        ],
    ));
    let after = json(run(
        root,
        &["catalog", "list", "--catalog", catalog, "--json"],
    ));
    assert_eq!(after["planned"][0]["fulfilled"], true);
    assert_eq!(after["assets"]["art/tile.png"]["review_note"], "Use this");
    let saved = fs::read(catalog).unwrap();
    for (target, status, note) in [
        (id, "in_review", "Await a file"),
        ("art/tile.png", "approved", "Use this"),
    ] {
        success(run(
            root,
            &[
                "catalog",
                "set-status",
                target,
                status,
                "--note",
                note,
                "--catalog",
                catalog,
            ],
        ));
        assert_eq!(fs::read(catalog).unwrap(), saved);
    }
    assert!(!root.join(".repograph").exists());
}

#[test]
fn init_zone_outline_and_missing_reference_exit_codes() {
    let repo = tempdir().unwrap();
    let root = repo.path();
    for d in ["docs", ".scratch", "lib", "pics", "old", "custom"] {
        fs::create_dir(root.join(d)).unwrap();
    }
    fs::write(root.join("docs/guide.md"), "[dead](../missing.png)").unwrap();
    fs::write(root.join(".scratch/a.png"), "hidden but indexed").unwrap();
    fs::write(root.join("pics/ui.png"), "media").unwrap();
    fs::write(root.join("custom/package.json"), "{}").unwrap();
    let preview = success(run(root, &["init", "--print"]));
    assert!(preview.contains("[zones.pics]") && !root.join("repograph.toml").exists());
    assert!(preview.contains("# use = [\"web-public\"]"));
    let tree = json(run(root, &["tree", "--json"]));
    assert_eq!(tree["files"], 4);
    let z = |label: &str| {
        tree["zones"]
            .as_array()
            .unwrap()
            .iter()
            .find(|z| z["label"] == label)
            .unwrap()
    };
    assert_eq!(z("custom")["role"], "code");
    assert_eq!(z("docs")["role"], "canonical");
    assert_eq!(z("pics")["root"][0]["collapsed"], true);
    let hidden = z(".scratch");
    assert_eq!(hidden["hidden"], true);
    assert_eq!(hidden["files"], 1);
    assert_eq!(hidden["root"], serde_json::json!([]));
    let refs = json(run(root, &["refs", "missing.png", "--json"]));
    assert_eq!(refs["type"], "missing");
    assert_eq!(refs["inbound"][0]["from"], "docs/guide.md");
    assert_eq!(run(root, &["refs", "elsewhere.png"]).status.code(), Some(1));
    assert!(!run(root, &["refs", "../outside"]).status.success());
    success(run(root, &["init"]));
    assert_eq!(
        fs::read_to_string(root.join("repograph.toml")).unwrap(),
        preview
    );
    assert!(!run(root, &["init"]).status.success());
    assert!(run(root, &["tree", "--zone", "custom"]).status.success());
}

#[test]
fn unknown_keys_warn_and_bad_enum_or_regex_names_key_and_file() {
    let repo = tempdir().unwrap();
    let root = repo.path();
    let path = root.join("local.toml");
    fs::write(&path, "[scan]\nextra_rule=true\n").unwrap();
    let args = ["tree", "--config", "local.toml"];
    let out = run(root, &args);
    assert!(out.status.success());
    assert!(String::from_utf8_lossy(&out.stderr).contains("scan.extra_rule"));
    for (key, value) in [("role", "weird"), ("naming_rule", "[")] {
        fs::write(&path, format!("[zones.one]\n{key}='{value}'")).unwrap();
        let out = run(root, &args);
        let msg = String::from_utf8_lossy(&out.stderr);
        assert!(
            !out.status.success() && msg.contains("local.toml") && msg.contains(key),
            "{msg}"
        );
    }
}
