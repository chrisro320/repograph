use super::{
    blob::object,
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
fn new_file(root: &Path, rules: &ScanRules, p: &str) -> Result<(String, bool, bool)> {
    let file = access::open(root, rules, p)?;
    let mut reader = BufReader::new(file);
    if reader.fill_buf()?.contains(&0) {
        return Ok((String::new(), false, true));
    }
    let mut content = Vec::new();
    let mut newlines = 0;
    let mut end_line = true;
    let mut size = 0;
    // Count the complete hunk without retaining more than a preview. Handle a huge line incrementally.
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
pub fn diff(root: &Path, rules: &ScanRules, rev: &str, p: &str) -> Result<FileDiff> {
    require(root)?;
    let mut before = None;
    let mut after = None;
    let (diff, truncated, binary) = if rev == "WORKTREE" {
        let head = head_exists(root)?;
        let changed = status(root, rules)?.into_iter().find(|c| c.path == p);
        let old = changed
            .as_ref()
            .and_then(|c| c.old_path.as_deref())
            .unwrap_or(p);
        if head && object(root, "HEAD", old)?.is_some() {
            before = Some(side("HEAD", old));
        }
        if access::checked(root, rules, p)?.is_file() {
            after = Some(side("WORKTREE", p));
        }
        if before.is_none() && after.is_some() {
            new_file(root, rules, p)?
        } else {
            let mut args = vec!["diff", "--no-color", "--no-ext-diff", "--no-textconv", "-M"];
            if head {
                args.push("HEAD");
            }
            args.extend(["--", p]);
            if old != p {
                args.push(old);
            }
            patch(root, &args)?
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
        if let Some(parent) = c.parents.first()
            && object(root, parent, old)?.is_some()
        {
            before = Some(side(parent, old));
        }
        if object(root, sha, p)?.is_some() {
            after = Some(side(sha, p));
        }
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
        patch(root, &args)?
    };
    if before.is_none() && after.is_none() {
        return Err(missing(p));
    }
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
