use super::{
    history::brief,
    runner::{command, require},
};
use crate::{
    api::{ChangeEntry, FileKind, GitSummary},
    config::ScanRules,
};
use anyhow::{Context, Result};
use std::path::Path;
struct State {
    branch: Option<String>,
    upstream: Option<String>,
    oid: Option<String>,
    ahead: usize,
    behind: usize,
    changes: Vec<ChangeEntry>,
}
pub(super) const STATUS: &[&str] = &["status", "--porcelain=v2", "--branch", "--untracked-files=all", "-z", "--"];
fn parse(root: &Path, rules: &ScanRules) -> Result<State> {
    require(root)?;
    parse_bytes(&command(root, STATUS)?, rules)
}
pub(super) fn snapshot(bytes: &[u8], rules: &ScanRules) -> Result<(Option<String>, Vec<ChangeEntry>)> {
    let state = parse_bytes(bytes, rules)?;
    Ok((state.oid, state.changes))
}
fn parse_bytes(bytes: &[u8], rules: &ScanRules) -> Result<State> {
    let mut lines = bytes.split(|&b| b == 0).filter(|v| !v.is_empty());
    let mut s = State {
        branch: None,
        upstream: None,
        oid: None,
        ahead: 0,
        behind: 0,
        changes: Vec::new(),
    };
    while let Some(l) = lines.next() {
        let l = String::from_utf8_lossy(l);
        if let Some(v) = l.strip_prefix("# ") {
            if let Some((key, value)) = v.split_once(' ') {
                match key {
                    "branch.head" if value != "(detached)" => s.branch = Some(value.into()),
                    "branch.oid" if value != "(initial)" => s.oid = Some(value.into()),
                    "branch.upstream" => s.upstream = Some(value.into()),
                    "branch.ab" => {
                        if let Some((a, b)) = value.split_once(' ') {
                            s.ahead = a.trim_start_matches('+').parse()?;
                            s.behind = b.trim_start_matches('-').parse()?;
                        }
                    }
                    _ => (),
                }
            }
            continue;
        }
        let (tag, line) = l.split_once(' ').context("git status record")?;
        let (xy, path, old) = match tag {
            "?" => ("??", line, None),
            "1" | "2" | "u" => {
                let n = match tag {
                    "2" => 9,
                    "u" => 10,
                    _ => 8,
                };
                let mut cols = line.splitn(n, ' ');
                let xy = cols.next().context("git XY status")?;
                let p = cols.last().context("git path")?;
                let old = if tag == "2" {
                    Some(
                        String::from_utf8_lossy(lines.next().context("rename source")?)
                            .into_owned(),
                    )
                } else {
                    None
                };
                (xy, p, old)
            }
            _ => continue,
        };
        if rules.excluded(path) {
            continue;
        }
        let status = if tag == "u" {
            "conflicted"
        } else if tag == "?" {
            "untracked"
        } else if xy.contains('R') {
            "renamed"
        } else if xy.contains('D') {
            "deleted"
        } else if xy.contains('A') || xy.contains('C') {
            "added"
        } else if xy.contains('T') {
            "typechange"
        } else {
            "modified"
        };
        s.changes.push(ChangeEntry {
            path: path.into(),
            old_path: old.filter(|p| !rules.excluded(p)),
            kind: FileKind::of(path),
            status,
            staged: !xy.starts_with(['.', '?']),
        });
    }
    Ok(s)
}
pub fn status(root: &Path, rules: &ScanRules) -> Result<Vec<ChangeEntry>> {
    Ok(parse(root, rules)?.changes)
}
pub fn summary(root: &Path, rules: &ScanRules) -> Result<GitSummary> {
    summarize(root, parse(root, rules)?)
}
pub fn summary_if_available(root: &Path, rules: &ScanRules) -> Result<Option<GitSummary>> {
    if !super::available(root)? {
        return Ok(None);
    }
    let state = parse_bytes(&command(root, STATUS)?, rules)?;
    Ok(Some(summarize(root, state)?))
}
fn summarize(root: &Path, s: State) -> Result<GitSummary> {
    let untracked = s.changes.iter().filter(|c| c.status == "untracked").count();
    Ok(GitSummary {
        branch: s.branch,
        upstream: s.upstream,
        ahead: s.ahead,
        behind: s.behind,
        head: s.oid.map(|oid| brief(root, &oid)).transpose()?,
        changed: s.changes.len() - untracked,
        untracked,
    })
}
