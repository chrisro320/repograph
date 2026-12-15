use serde_json::{Value, json};
use std::{
    fs,
    path::Path,
    process::{Command, Output},
};
fn run(root: &Path, catalog: &Path, args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_repograph"))
        .env("REPOGRAPH_LANG", "zh-TW")
        .env_remove("LC_ALL").env_remove("LC_MESSAGES").env_remove("LANG")
        .current_dir(root)
        .arg("--catalog")
        .arg(catalog)
        .args(args)
        .output()
        .unwrap()
}
fn ok(root: &Path, catalog: &Path, args: &[&str]) -> Value {
    let o = run(root, catalog, args);
    assert!(o.status.success(), "{args:?}: {}", String::from_utf8_lossy(&o.stderr));
    serde_json::from_slice(&o.stdout).unwrap()
}
#[test]
fn cleanup_dry_run_requires_yes_then_trash_cli_restores_and_purges() {
    let d = tempfile::tempdir().unwrap();
    let e = tempfile::tempdir().unwrap();
    let root = d.path();
    let cat = e.path().join("cases.json");
    fs::create_dir(root.join("lab")).unwrap();
    fs::write(root.join("lab/tile.png"), b"tile").unwrap();
    fs::write(
        root.join("repograph.toml"),
        "[zones.lab]\nrole='experiment'\npaths=['lab']\n",
    )
    .unwrap();
    fs::write(&cat,json!({"version":2,"planned":[],"docs":{},"assets":{"lab/tile.png":{"status":"draft","category":null,"category_source":null,"suggestion":null,"fields":{},"review_note":"","tags":[],"cleanup":"to_clean","provenance":null,"updated_at":"2026-01-01T00:00:00Z"}}}).to_string()).unwrap();
    let plan = ok(root, &cat, &["cleanup", "plan", "--json"]);
    assert_eq!(plan["items"][0]["risk"], "review");
    let dry = run(root, &cat, &["cleanup", "apply", "--json"]);
    assert_eq!(dry.status.code(), Some(2));
    assert_eq!(serde_json::from_slice::<Value>(&dry.stdout).unwrap(), plan);
    assert!(!root.join(".repograph").exists());
    let batch = ok(
        root,
        &cat,
        &["cleanup", "apply", "--yes", "--reason", "cli", "--json"],
    );
    let id = batch["batch"]["id"].as_str().unwrap();
    assert_eq!(ok(root, &cat, &["trash", "list", "--json"])["bytes"], 4);
    assert_eq!(
        ok(
            root,
            &cat,
            &[
                "trash",
                "restore",
                root.to_str().unwrap(),
                id,
                "lab/tile.png",
                "--json"
            ]
        )["restored"],
        json!(["lab/tile.png"])
    );
    assert_eq!(fs::read(root.join("lab/tile.png")).unwrap(), b"tile");
    assert!(
        ok(root, &cat, &["trash", "list", "--json"])["batches"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    let batch = ok(
        root,
        &cat,
        &["cleanup", "apply", "--yes", "--reason", "cli", "--json"],
    );
    let id = batch["batch"]["id"].as_str().unwrap();
    assert!(
        !run(root, &cat, &["trash", "purge", id, "--confirm", "wrong"])
            .status
            .success()
    );
    assert_eq!(
        ok(
            root,
            &cat,
            &["trash", "purge", id, "--confirm", id, "--json"]
        )["purged"],
        id
    );
    assert!(
        ok(root, &cat, &["trash", "list", "--json"])["batches"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    assert!(!root.join("lab/tile.png").exists());
}
