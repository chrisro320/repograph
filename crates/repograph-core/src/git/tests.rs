use super::*;
use crate::config::ScanRules;
use std::{fs, io::Read, path::Path};
fn git(p: &Path, args: &[&str]) {
    let r = std::process::Command::new("git")
        .arg("-C")
        .arg(p)
        .args([
            "-c",
            "user.name=A",
            "-c",
            "user.email=a@invalid.test",
            "-c",
            "commit.gpgsign=false",
        ])
        .args(args)
        .output()
        .unwrap();
    assert!(r.status.success(), "{}", String::from_utf8_lossy(&r.stderr));
}
#[test]
fn git_root_rename_binary_ranges_and_worktree_changes() {
    let d = tempfile::tempdir().unwrap();
    let p = d.path();
    let r = ScanRules::default();
    git(p, &["init", "-q"]);
    assert!(summary(p, &r).unwrap().head.is_none());
    fs::write(p.join("with space.md"), "# first\n").unwrap();
    fs::write(p.join("sprite.png"), b"\0binary").unwrap();
    git(p, &["add", "--", "with space.md", "sprite.png"]);
    git(p, &["commit", "-qm", "initial"]);
    let first = commit(p, &r, "HEAD").unwrap();
    assert_eq!(first.files.len(), 2);
    assert!(first.parents.is_empty());
    assert!(
        first
            .files
            .iter()
            .any(|f| f.path == "sprite.png" && f.binary)
    );
    let f = diff(p, &r, "HEAD", "sprite.png").unwrap();
    assert!(f.binary && f.before.is_none() && f.after.is_some());
    git(p, &["mv", "--", "with space.md", "renamed.md"]);
    let st = status(p, &r).unwrap();
    assert_eq!(st[0].old_path.as_deref(), Some("with space.md"));
    assert_eq!(st[0].status, "renamed");
    git(p, &["commit", "-qm", "rename"]);
    let c = commit(p, &r, "HEAD").unwrap();
    assert_eq!(c.files[0].old_path.as_deref(), Some("with space.md"));
    assert_eq!(log(p, &r, 1, 0, None).unwrap().commits.len(), 1);
    assert!(log(p, &r, 1, 0, None).unwrap().has_more);
    let diff_ = diff(p, &r, "HEAD", "renamed.md").unwrap();
    assert_eq!(diff_.before.unwrap().path, "with space.md");
    let (mut binary, _) = blob(p, &first.entry.brief.sha, "sprite.png").unwrap();
    let mut buf = vec![];
    binary.read_to_end(&mut buf).unwrap();
    assert_eq!(&buf, b"\0binary");
    fs::write(p.join("renamed.md"), "# modified\n").unwrap();
    fs::write(p.join("untracked.md"), "fresh\n").unwrap();
    assert!(
        diff(p, &r, "WORKTREE", "renamed.md")
            .unwrap()
            .diff
            .contains("+# modified")
    );
    let added = diff(p, &r, "WORKTREE", "untracked.md").unwrap();
    assert!(added.before.is_none() && added.diff.contains("+fresh"));
    assert!(blob(p, "--all", "sprite.png").is_err());
}
