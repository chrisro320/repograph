use repograph_core::{config::ScanRules, git};
use std::{fs, io::Read, process::Command};

#[test]
fn git_previews_hide_both_private_key_sides_without_changing_ordinary_diffs() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    let run = |args: &[&str]| {
        let out = Command::new("git").current_dir(root).args(["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"])
            .args(args).output().unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8(out.stdout).unwrap()
    };
    run(&["init", "-q"]);
    let key = format!("-----BEGIN CERTIFICATE-----\n{}\n-----END CERTIFICATE-----\n-----BEGIN PRIVATE KEY-----\nnot-real-private-material\n-----END PRIVATE KEY-----\n", "A".repeat(16_320));
    fs::write(root.join("bundle.pem"), key).unwrap();
    fs::write(root.join("notes.txt"), "before\n").unwrap();
    run(&["add", "--", "bundle.pem", "notes.txt"]);
    run(&["commit", "-qm", "initial"]);
    let first = run(&["rev-parse", "HEAD"]);
    let rules = ScanRules::default();
    assert!(git::blob(root, first.trim(), "bundle.pem").unwrap_err().to_string().contains("私鑰"));
    assert_eq!(git::diff(root, &rules, first.trim(), "bundle.pem").unwrap().diff, "變更後的私鑰內容已隱藏。");
    fs::write(root.join("bundle.pem"), "public\n").unwrap();
    fs::write(root.join("notes.txt"), "after\n").unwrap();
    assert_eq!(git::diff(root, &rules, "WORKTREE", "bundle.pem").unwrap().diff, "變更前的私鑰內容已隱藏。");
    let plain = run(&["diff", "--no-color", "--no-ext-diff", "--no-textconv", "-M", "HEAD", "--", "notes.txt"]);
    assert_eq!(git::diff(root, &rules, "WORKTREE", "notes.txt").unwrap().diff, plain);
    run(&["commit", "-qam", "replace"]);
    let last = run(&["rev-parse", "HEAD"]);
    assert_eq!(git::diff(root, &rules, last.trim(), "bundle.pem").unwrap().diff, "變更前的私鑰內容已隱藏。");
    let mut text = String::new();
    git::blob(root, last.trim(), "bundle.pem").unwrap().0.read_to_string(&mut text).unwrap();
    assert_eq!(text, "public\n");
}
