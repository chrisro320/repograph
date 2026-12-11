use super::{
    blob::{object, private_object},
    history,
    runner::{git_cmd, head_exists, require},
    status,
};
use crate::{
    access,
    api::{DiffSide, FileDiff, FileKind},
    config::ScanRules,
    error::missing,
};
use anyhow::{Context, Result, ensure};
use std::{
    io::{BufRead, BufReader, Read},
    path::Path,
    process::Stdio,
};
const CAP: usize = 1024 * 1024;
fn side(rev: &str, path: &str) -> DiffSide {
    DiffSide {
        rev: rev.into(),
        path: path.into(),
    }
}
fn changed_paths(root: &Path, args: &[&str]) -> Result<Vec<u8>> {
    let separator = args.iter().position(|arg| *arg == "--").expect("literal diff paths");
    let mut names: Vec<_> = args[..separator].iter().copied()
        .filter(|arg| !matches!(*arg, "-M" | "-p")).collect();
    names.extend(["--name-only", "--no-renames", "-z"]);
    names.extend_from_slice(&args[separator..]);
    super::runner::command(root, &names)
}

struct Compared<'a> {
    path: &'a str,
    old: &'a str,
    parent: Option<&'a str>,
    commit: Option<&'a str>,
}

impl Compared<'_> {
    fn additional_redaction(&self, root: &Path, rules: &ScanRules, args: &[&str]) -> Result<Option<(String, bool, bool)>> {
        for bytes in changed_paths(root, args)?.split(|&b| b == 0).filter(|p| !p.is_empty()) {
            let path = std::str::from_utf8(bytes).context(crate::tr!("git.filename_failed"))?;
            let historical = |rev: &str| -> Result<bool> {
                match object(root, rev, path)? {
                    Some(oid) => private_object(root, &oid),
                    None => Ok(false),
                }
            };
            let before = path != self.old && self.parent.map(historical).transpose()?.unwrap_or(false);
            let after = if path == self.path { false }
                else if let Some(rev) = self.commit { historical(rev)? }
                else { access::checked(root, rules, path)?.is_file() && crate::scan::private_file(&access::open(root, rules, path)?)? };
            if let Some(hide) = redacted(before, after) { return Ok(Some(hide)); }
        }
        Ok(None)
    }
}

fn patch(root: &Path, args: &[&str]) -> Result<(String, bool, bool)> {
    let mut child = git_cmd(root, args)?
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let mut bytes = Vec::new();
    child
        .stdout
        .take()
        .context("git diff stdout")?
        .take(CAP as u64 + 1)
        .read_to_end(&mut bytes)?;
    let truncated = bytes.len() > CAP;
    if truncated {
        let _ = child.kill();
    }
    let status = child.wait()?;
    ensure!(truncated || status.success(), "git diff exited {status}");
    bytes.truncate(CAP);
    let binary = bytes
        .split(|&b| b == b'\n')
        .any(|l| l.starts_with(b"Binary files ") || l == b"GIT binary patch");
    Ok((
        if binary {
            String::new()
        } else {
            String::from_utf8_lossy(&bytes).into_owned()
        },
        truncated,
        binary,
    ))
}
fn new_file(file: &std::fs::File, p: &str) -> Result<(String, bool, bool)> {
    let mut reader = BufReader::new(file);
    if reader.fill_buf()?.contains(&0) {
        return Ok((String::new(), false, true));
    }
    let mut content = Vec::new();
    let mut newlines = 0;
    let mut end_line = true;
    let mut size = 0;
    loop {
        let buf = reader.fill_buf()?;
        if buf.is_empty() {
            break;
        }
        for &b in buf {
            if end_line && content.len() < CAP {
                content.push(b'+');
            }
            if content.len() < CAP {
                content.push(b);
            }
            end_line = b == b'\n';
            newlines += usize::from(end_line);
            size += 1;
        }
        let n = buf.len();
        reader.consume(n);
    }
    let lines = newlines + usize::from(!end_line);
    let mut header =
        format!("diff --git a/{p} b/{p}\nnew file mode 100644\n--- /dev/null\n+++ b/{p}\n")
            .into_bytes();
    if lines > 0 {
        header.extend_from_slice(format!("@@ -0,0 +1,{lines} @@\n").as_bytes());
        header.extend(content);
        if !end_line {
            header.extend_from_slice(b"\n\\ No newline at end of file\n");
        }
    }
    let truncated = header.len() > CAP || size > CAP;
    header.truncate(CAP);
    Ok((
        String::from_utf8_lossy(&header).into_owned(),
        truncated,
        false,
    ))
}
fn redacted(before: bool, after: bool) -> Option<(String, bool, bool)> {
    let message = match (before, after) {
        (true, true) => crate::tr!("git.redacted_both"),
        (true, false) => crate::tr!("git.redacted_before"),
        (false, true) => crate::tr!("git.redacted_after"),
        (false, false) => return None,
    };
    Some((message.into(), false, false))
}

pub fn diff(root: &Path, rules: &ScanRules, rev: &str, p: &str) -> Result<FileDiff> {
    require(root)?;
    let mut before = None;
    let mut after = None;
    let (diff, truncated, binary) = if rev == "WORKTREE" {
        let head = head_exists(root)?.then(|| super::runner::commit_id(root, "HEAD")).transpose()?;
        let changed = status(root, rules)?.into_iter().find(|c| c.path == p);
        let old = changed
            .as_ref()
            .and_then(|c| c.old_path.as_deref())
            .unwrap_or(p);
        let mut private_before = false;
        let mut private_after = false;
        if let Some(head) = &head && let Some(oid) = object(root, head, old)? {
            private_before = private_object(root, &oid)?;
            before = Some(side("HEAD", old));
        }
        let current = if access::checked(root, rules, p)?.is_file() {
            let file = access::open(root, rules, p)?;
            private_after = crate::scan::private_file(&file)?;
            after = Some(side("WORKTREE", p));
            Some(file)
        } else { None };
        if before.is_none() && after.is_none() { return Err(missing(p)); }
        if let Some(hidden) = redacted(private_before, private_after) {
            hidden
        } else if before.is_none() && let Some(file) = &current {
            new_file(file, p)?
        } else {
            let mut args = vec!["diff", "--no-color", "--no-ext-diff", "--no-textconv", "-M"];
            if let Some(head) = &head {
                args.push(head);
            }
            args.extend(["--", p]);
            if old != p {
                args.push(old);
            }
            let paths = Compared { path: p, old, parent: head.as_deref(), commit: None };
            if (before.is_none() || after.is_none() || old != p)
                && let Some(hidden) = paths.additional_redaction(root, rules, &args)?
            { hidden } else { patch(root, &args)? }
        }
    } else {
        let c = history::commit(root, rules, rev)?;
        let sha = &c.entry.brief.sha;
        let old = c
            .files
            .iter()
            .find(|f| f.path == p)
            .and_then(|f| f.old_path.as_deref())
            .unwrap_or(p);
        let mut private_before = false;
        let mut private_after = false;
        if let Some(parent) = c.parents.first()
            && let Some(oid) = object(root, parent, old)?
        {
            private_before = private_object(root, &oid)?;
            before = Some(side(parent, old));
        }
        if let Some(oid) = object(root, sha, p)? {
            private_after = private_object(root, &oid)?;
            after = Some(side(sha, p));
        }
        if before.is_none() && after.is_none() { return Err(missing(p)); }
        if let Some(hidden) = redacted(private_before, private_after) {
            hidden
        } else {
            let mut args = vec![
                "diff-tree",
                "--no-color",
                "--no-ext-diff",
                "--no-textconv",
                "--no-commit-id",
                "--root",
                "-r",
                "-p",
                "-M",
            ];
            if let Some(parent) = c.parents.first() {
                args.push(parent);
            }
            args.extend([sha, "--", p]);
            if old != p {
                args.push(old);
            }
            let paths = Compared { path: p, old, parent: c.parents.first().map(String::as_str), commit: Some(sha) };
            if (before.is_none() || after.is_none() || old != p)
                && let Some(hidden) = paths.additional_redaction(root, rules, &args)?
            { hidden } else { patch(root, &args)? }
        }
    };
    Ok(FileDiff {
        path: p.into(),
        rev: rev.into(),
        kind: FileKind::of(p),
        before,
        after,
        binary,
        diff,
        truncated,
    })
}
