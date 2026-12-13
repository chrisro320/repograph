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
    assert!(summary_if_available(p, &r).unwrap().is_none());
    git(p, &["init", "-q"]);
    assert!(summary(p, &r).unwrap().head.is_none());
    assert!(summary_if_available(p, &r).unwrap().unwrap().head.is_none());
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
#[test]
fn history_previews_are_bounded_and_only_sample_counted_paths() {
    let d = tempfile::tempdir().unwrap();
    let p = d.path();
    let rules = ScanRules { exclude: vec!["private".into()], ..Default::default() };
    git(p, &["init", "-q"]);
    fs::create_dir(p.join("private")).unwrap();
    for file in ["private/a", "b", "c", "d", "e", "f"] {
        fs::write(p.join(file), format!("{file}\n")).unwrap();
    }
    git(p, &["add", "-A"]);
    let subject = "Long subject ".repeat(40);
    git(p, &["commit", "-qm", subject.trim(), "-m", &"測".repeat(900)]);
    git(p, &["tag", "sample"]);
    git(p, &["mv", "private/a", "a new"]);
    git(p, &["mv", "c", "private/c"]);
    fs::write(p.join("binary"), b"\0binary").unwrap();
    git(p, &["add", "-A"]);
    git(p, &["commit", "-qm", "move"]);
    let log = log(p, &rules, 2, 0, None).unwrap();
    let renamed = &log.commits[0];
    assert!(renamed.body_preview.is_empty());
    assert!(renamed.decorations.contains("HEAD"));
    assert_eq!(renamed.entry.files_changed, 2);
    assert_eq!(renamed.sample_paths, ["a new", "binary"]);
    assert_eq!((renamed.entry.insertions, renamed.entry.deletions), (0, 0));
    let first = &log.commits[1];
    assert_eq!(first.entry.brief.subject, subject.trim());
    assert_eq!(first.body_preview, format!("{}…", "測".repeat(320)));
    assert!(first.decorations.contains("tag: sample"));
    assert_eq!(first.entry.files_changed, 5);
    assert_eq!((first.entry.insertions, first.entry.deletions), (5, 0));
    assert_eq!(first.sample_paths, ["b", "c", "d", "e"]);
    assert!(!serde_json::to_string(&log).unwrap().contains("private/"));
}
#[test]
fn history_graph_replays_the_frontier_across_a_merge_and_filters_before_paging() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path();
    let rules = ScanRules::default();
    git(p, &["init", "-q", "--initial-branch=main"]);
    git(p, &["commit", "--allow-empty", "-qm", "start"]);
    git(p, &["checkout", "-qb", "feature/view"]);
    fs::write(p.join("side.txt"), "side\n").unwrap();
    git(p, &["add", "side.txt"]);
    git(p, &["commit", "-qm", "review side", "-m", "Literal --all [path]"]);
    git(p, &["tag", "checkpoint"]);
    git(p, &["update-ref", "refs/remotes/origin/review", "HEAD"]);
    git(p, &["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/review"]);
    git(p, &["checkout", "-q", "main"]);
    fs::write(p.join("main.txt"), "main\n").unwrap();
    git(p, &["add", "main.txt"]);
    git(p, &["commit", "-qm", "review main"]);
    git(p, &["merge", "-q", "--no-ff", "-m", "join", "feature/view"]);
    let page = |limit, skip, path, scope, q| scoped_log(p, &rules, limit, skip, path, scope, q).unwrap();
    let full = page(20, 0, None, "current", "");
    assert_eq!(full.commits.len(), 4);
    assert!(!full.has_more);
    assert_eq!(full.branches, ["refs/heads/feature/view", "refs/heads/main", "refs/remotes/origin/review"]);
    assert_eq!(full.lanes, Some(Vec::new()));
    let merge = &full.commits[0];
    assert_eq!(merge.parents.len(), 2);
    assert_eq!(merge.sample_paths, ["side.txt"]);
    let mut split = merge.parents.iter().cloned().map(Some).collect::<Vec<_>>();
    assert_eq!(page(1, 1, None, "current", "").lanes.as_ref(), Some(&split));
    let first_lane = merge.parents.iter().position(|id| *id == full.commits[1].entry.brief.sha).unwrap();
    split[first_lane] = Some(full.commits[3].entry.brief.sha.clone());
    assert_eq!(page(1, 2, None, "current", "").lanes.as_ref(), Some(&split));
    let last = page(1, 3, None, "current", "");
    let lanes = last.lanes.unwrap();
    assert_eq!(lanes[first_lane].as_ref(), Some(&full.commits[3].entry.brief.sha));
    assert_eq!(lanes.iter().flatten().count(), 1);
    assert!(!last.has_more);
    for (i, row) in full.commits.iter().enumerate() {
        let single = page(1, i, None, "current", "");
        assert_eq!(single.commits[0].entry.brief.sha, row.entry.brief.sha);
        assert_eq!(single.has_more, i < 3);
    }
    let side = page(10, 0, None, "refs/heads/feature/view", "");
    assert_eq!(side.commits.len(), 2);
    assert_eq!(side.commits[0].entry.brief.sha, merge.parents[1]);
    assert!(side.commits[0].decorations.contains("tag: checkpoint"));
    assert_eq!(page(10, 0, None, "refs/remotes/origin/review", "").commits.len(), 2);
    for scope in ["--all", "HEAD~1", "refs/tags/checkpoint", "refs/heads/main^", "refs/heads/absent"] {
        assert!(scoped_log(p, &rules, 10, 0, None, scope, "").is_err());
    }
    let filtered = page(1, 0, None, "current", "REVIEW");
    assert!(filtered.lanes.is_none() && filtered.has_more);
    let next = page(1, 1, None, "current", "review");
    assert!(!next.has_more);
    assert_ne!(filtered.commits[0].entry.brief.sha, next.commits[0].entry.brief.sha);
    assert_eq!(page(10, 0, None, "all", "--all [path]").commits.len(), 1);
    assert_eq!(page(10, 0, None, "all", &merge.entry.brief.short).commits.len(), 1);
    let path = page(10, 0, Some("side.txt"), "current", "");
    assert!(path.lanes.is_none() && !path.commits.is_empty());
    assert!(path.commits.iter().all(|row| row.sample_paths == ["side.txt"]));
    assert!(page(10, 0, Some("side.txt"), "current", "main").commits.is_empty());
}

#[test]
fn history_graph_handles_detached_unborn_and_disconnected_roots() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path();
    let rules = ScanRules::default();
    let page = |scope| scoped_log(p, &rules, 10, 0, None, scope, "").unwrap();
    git(p, &["init", "-q", "--initial-branch=main"]);
    assert!(page("all").commits.is_empty());
    git(p, &["commit", "--allow-empty", "-qm", "one"]);
    git(p, &["checkout", "-q", "--orphan", "independent"]);
    assert!(page("current").commits.is_empty());
    assert_eq!(page("all").commits.len(), 1);
    git(p, &["commit", "--allow-empty", "-qm", "two"]);
    git(p, &["checkout", "-q", "--detach"]);
    git(p, &["commit", "--allow-empty", "-qm", "detached"]);
    assert!(summary(p, &rules).unwrap().branch.is_none());
    assert_eq!(page("current").commits.len(), 2);
    assert!(history::cache_has_log(p, &rules, 10, 0, None, "current", ""));
    assert_eq!(page("refs/heads/main").commits.len(), 1);
    let all = page("all");
    assert_eq!(all.commits.len(), 3);
    assert_eq!(all.commits.iter().filter(|row| row.parents.is_empty()).count(), 2);
}
#[test]
fn git_history_cache_tracks_head_refs_rules_and_arguments() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path();
    let rules = ScanRules::default();
    git(p, &["init", "-q", "--initial-branch=main"]);
    fs::write(p.join("tracked.txt"), "first\n").unwrap();
    fs::write(p.join("hidden.txt"), "hidden\n").unwrap();
    git(p, &["add", "-A"]);
    git(p, &["commit", "-qm", "first"]);

    let first = last(p, "tracked.txt").unwrap().unwrap();
    assert!(history::cache_has_last(p, "tracked.txt"));
    assert_eq!(last(p, "tracked.txt").unwrap().unwrap().sha, first.sha);
    assert!(last(p, "missing.txt").unwrap().is_none());
    assert!(history::cache_has_last(p, "missing.txt"));

    let initial = scoped_log(p, &rules, 10, 0, None, "current", "").unwrap();
    assert!(history::cache_has_log(p, &rules, 10, 0, None, "current", ""));
    assert_eq!(initial.commits[0].entry.brief.sha, first.sha);
    let detail = commit(p, &rules, "HEAD").unwrap();
    assert!(history::cache_has_commit(p, &rules, "HEAD", &first.sha));
    assert_eq!(detail.files.len(), 2);

    let filtered = ScanRules { exclude: vec!["hidden.txt".into()], ..Default::default() };
    assert_eq!(commit(p, &filtered, "HEAD").unwrap().files.len(), 1);
    assert_eq!(scoped_log(p, &filtered, 10, 0, None, "current", "").unwrap().commits[0].entry.files_changed, 1);
    assert!(scoped_log(p, &rules, 10, 0, Some("missing.txt"), "current", "").unwrap().commits.is_empty());
    assert!(scoped_log(p, &rules, 10, 0, None, "current", "absent").unwrap().commits.is_empty());

    git(p, &["tag", "new-tag"]);
    let tagged = scoped_log(p, &rules, 10, 0, None, "current", "").unwrap();
    assert!(tagged.commits[0].decorations.contains("tag: new-tag"));
    git(p, &["checkout", "-qb", "other"]);
    let checked_out = scoped_log(p, &rules, 10, 0, None, "current", "").unwrap();
    assert!(checked_out.commits[0].decorations.contains("HEAD -> other"));
    assert!(checked_out.branches.iter().any(|branch| branch == "refs/heads/other"));

    fs::write(p.join("tracked.txt"), "second\n").unwrap();
    assert_eq!(last(p, "tracked.txt").unwrap().unwrap().sha, first.sha);
    assert!(!status(p, &rules).unwrap().is_empty());
    git(p, &["commit", "-qam", "second"]);
    let second = last(p, "tracked.txt").unwrap().unwrap();
    assert_ne!(second.sha, first.sha);
    assert_eq!(commit(p, &rules, "HEAD").unwrap().entry.brief.sha, second.sha);
    assert_eq!(scoped_log(p, &rules, 10, 0, None, "current", "").unwrap().commits[0].entry.brief.sha, second.sha);

    git(p, &["reset", "-q", "--hard", "HEAD^"]);
    assert_eq!(last(p, "tracked.txt").unwrap().unwrap().sha, first.sha);
    assert_eq!(commit(p, &rules, "HEAD").unwrap().entry.brief.sha, first.sha);
    assert_eq!(scoped_log(p, &rules, 10, 0, None, "current", "").unwrap().commits[0].entry.brief.sha, first.sha);

    git(p, &["config", "core.abbrev", "12"]);
    assert_eq!(last(p, "tracked.txt").unwrap().unwrap().short.len(), 12);
    assert_eq!(summary(p, &rules).unwrap().head.unwrap().short.len(), 12);
    assert_eq!(commit(p, &rules, "HEAD").unwrap().entry.brief.short.len(), 12);
    assert_eq!(scoped_log(p, &rules, 10, 0, None, "current", "").unwrap().commits[0].entry.brief.short.len(), 12);
}

#[test]
fn git_history_observes_worktree_attributes() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path();
    let rules = ScanRules::default();
    git(p, &["init", "-q"]);
    fs::write(p.join("example.txt"), "plain text\n").unwrap();
    git(p, &["add", "-A"]);
    git(p, &["commit", "-qm", "text"]);
    assert_eq!(commit(p, &rules, "HEAD").unwrap().files[0].additions, Some(1));
    assert_eq!(scoped_log(p, &rules, 10, 0, None, "current", "").unwrap().commits[0].entry.insertions, 1);

    fs::write(p.join(".gitattributes"), "example.txt binary\n").unwrap();
    assert_eq!(commit(p, &rules, "HEAD").unwrap().files[0].additions, None);
    assert_eq!(scoped_log(p, &rules, 10, 0, None, "current", "").unwrap().commits[0].entry.insertions, 0);

    fs::write(p.join(".gitattributes"), "example.txt text\n").unwrap();
    assert_eq!(commit(p, &rules, "HEAD").unwrap().files[0].additions, Some(1));
    assert_eq!(scoped_log(p, &rules, 10, 0, None, "current", "").unwrap().commits[0].entry.insertions, 1);
}

#[test]
fn commit_patch_keeps_listed_paths_and_clips_long_files() {
    let d = tempfile::tempdir().unwrap();
    let p = d.path();
    git(p, &["init", "-q"]);
    fs::write(p.join("a.md"), "one\n").unwrap();
    fs::write(p.join("secret.txt"), "hidden\n").unwrap();
    git(p, &["add", "--", "a.md", "secret.txt"]);
    git(p, &["commit", "-qm", "first"]);
    let first = patch(p, "HEAD", &["a.md".into()], 4096, 65536).unwrap();
    assert!(first.text.contains("+one") && !first.text.contains("hidden") && !first.truncated);
    fs::write(p.join("a.md"), "line\n".repeat(400)).unwrap();
    fs::write(p.join("b.md"), "b\n").unwrap();
    git(p, &["add", "--", "a.md", "b.md"]);
    git(p, &["commit", "-qm", "second"]);
    let paths = ["a.md".to_owned(), "b.md".to_owned()];
    let clipped = patch(p, "HEAD", &paths, 300, 65536).unwrap();
    assert!(clipped.truncated && clipped.text.contains("[diff truncated]") && clipped.text.contains("+b"));
    assert!(clipped.text.split("diff --git ").all(|part| part.len() < 340));
    let capped = patch(p, "HEAD", &paths, 300, 320).unwrap();
    assert!(capped.truncated && capped.text.ends_with("[1 more files omitted]\n"));
    assert!(patch(p, "HEAD", &[], 300, 320).unwrap().text.is_empty());
    fs::write(p.join("b.md"), "-----BEGIN PRIVATE KEY-----\nabc\n").unwrap();
    git(p, &["commit", "-qam", "third"]);
    let withheld = patch(p, "HEAD", &["b.md".into()], 4096, 65536).unwrap();
    assert!(withheld.text.contains("[private key content withheld]") && !withheld.text.contains("abc"));
}
