use super::runner::{command, commit_id, head_exists, require};
use crate::{api::*, config::ScanRules};
use anyhow::{Context, Result};
use std::{collections::HashMap, path::Path};
const BRIEF: &str = "--format=%H%x00%h%x00%an%x00%at%x00%s";
fn text(b: &[u8]) -> String {
    String::from_utf8_lossy(b).into_owned()
}
fn stamp(b: &[u8]) -> Result<String> {
    let dt = chrono::DateTime::from_timestamp(std::str::from_utf8(b)?.parse()?, 0)
        .context("git timestamp out of range")?;
    Ok(dt.to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
}
fn read_brief(cols: &[&[u8]]) -> Result<CommitBrief> {
    anyhow::ensure!(cols.len() >= 5, "incomplete git log record");
    Ok(CommitBrief {
        sha: text(cols[0]),
        short: text(cols[1]),
        author: text(cols[2]),
        date: stamp(cols[3])?,
        subject: text(cols[4]),
    })
}
pub(super) fn brief(root: &Path, sha: &str) -> Result<CommitBrief> {
    let bytes = command(root, &["log", "-1", "-z", BRIEF, sha, "--"])?;
    read_brief(&bytes.split(|&b| b == 0).collect::<Vec<_>>())
}
pub fn last(root: &Path, p: &str) -> Result<Option<CommitBrief>> {
    if !super::available(root)? || !head_exists(root)? {
        return Ok(None);
    }
    let bytes = command(root, &["log", "-1", "-z", BRIEF, "--", p])?;
    if bytes.is_empty() {
        return Ok(None);
    }
    Ok(Some(read_brief(
        &bytes.split(|&b| b == 0).collect::<Vec<_>>(),
    )?))
}
struct Stat {
    path: String,
    old: Option<String>,
    adds: Option<u64>,
    dels: Option<u64>,
}
fn stat(line: &[u8], fields: &[&[u8]], i: &mut usize) -> Result<Stat> {
    let mut cols = line.splitn(3, |&b| b == b'\t');
    let num = |b: Option<&[u8]>| -> Result<Option<u64>> {
        let b = b.context("numstat columns")?;
        if b == b"-" {
            Ok(None)
        } else {
            Ok(Some(std::str::from_utf8(b)?.parse()?))
        }
    };
    let adds = num(cols.next())?;
    let dels = num(cols.next())?;
    let p = cols.next().context("numstat path")?;
    let (old, path) = if p.is_empty() {
        let pair = fields.get(*i..*i + 2).context("git rename fields")?;
        *i += 2;
        (Some(text(pair[0])), text(pair[1]))
    } else {
        (None, text(p))
    };
    Ok(Stat {
        path,
        old,
        adds,
        dels,
    })
}
pub fn log(
    root: &Path,
    rules: &ScanRules,
    limit: usize,
    skip: usize,
    path: Option<&str>,
) -> Result<GitLog> {
    require(root)?;
    if !head_exists(root)? {
        return Ok(GitLog {
            commits: vec![],
            has_more: false,
        });
    }
    let limit = limit.min(200);
    let n = format!("--max-count={}", limit + 1);
    let sk = format!("--skip={skip}");
    let mut args = vec![
        "log",
        "--no-ext-diff",
        "--no-textconv",
        "--diff-merges=first-parent",
        "-M",
        "-z",
        "--numstat",
        "--format=%x00RG%x00%H%x00%h%x00%an%x00%at%x00%s%x00",
        &n,
        &sk,
        "--",
    ];
    if let Some(path) = path.filter(|p| !p.is_empty()) {
        args.push(path)
    }
    let bytes = command(root, &args)?;
    let fields: Vec<_> = bytes.split(|&b| b == 0).collect();
    let mut commits: Vec<LogEntry> = vec![];
    let mut i = 0;
    while i < fields.len() {
        let tok = fields[i];
        i += 1;
        if tok.is_empty() {
            continue;
        }
        if tok == b"RG" {
            let record = fields.get(i..i + 5).context("git log header")?;
            commits.push(LogEntry {
                brief: read_brief(record)?,
                files_changed: 0,
                insertions: 0,
                deletions: 0,
            });
            i += 5;
            continue;
        }
        let line = tok.strip_prefix(b"\n").unwrap_or(tok);
        let st = stat(line, &fields, &mut i)?;
        if !rules.excluded(&st.path) {
            let entry = commits.last_mut().context("stat before commit")?;
            entry.files_changed += 1;
            entry.insertions += st.adds.unwrap_or(0);
            entry.deletions += st.dels.unwrap_or(0);
        }
    }
    let has_more = commits.len() > limit;
    commits.truncate(limit);
    Ok(GitLog { commits, has_more })
}
pub(super) fn parent_ids(root: &Path, id: &str) -> Result<Vec<String>> {
    let b = command(root, &["show", "-s", "--format=%P", id, "--"])?;
    Ok(std::str::from_utf8(&b)?
        .split_ascii_whitespace()
        .map(str::to_owned)
        .collect())
}
pub(super) fn changed(root: &Path, sha: &str, parent: Option<&str>, opt: &str) -> Result<Vec<u8>> {
    let mut args = vec![
        "diff-tree",
        "--no-ext-diff",
        "--no-textconv",
        "--root",
        "--no-commit-id",
        "-r",
        "-M",
        "-z",
        opt,
    ];
    if let Some(p) = parent {
        args.push(p)
    }
    args.extend([sha, "--"]);
    command(root, &args)
}
pub fn commit(root: &Path, rules: &ScanRules, rev: &str) -> Result<CommitDetail> {
    let id = commit_id(root, rev)?;
    let parents = parent_ids(root, &id)?;
    let parent = parents.first().map(String::as_str);
    let name = changed(root, &id, parent, "--name-status")?;
    let num = changed(root, &id, parent, "--numstat")?;
    let fields: Vec<_> = num.split(|&b| b == 0).collect();
    let mut i = 0;
    let mut stats = HashMap::new();
    while i < fields.len() {
        let line = fields[i];
        i += 1;
        if line.is_empty() {
            continue;
        }
        let st = stat(line, &fields, &mut i)?;
        stats.insert(st.path.clone(), st);
    }
    let mut names = name.split(|&b| b == 0).filter(|p| !p.is_empty());
    let mut files = vec![];
    let mut insertions = 0;
    let mut deletions = 0;
    while let Some(change) = names.next() {
        let tag = change[0];
        let mut p = names.next().context("git changed file path")?;
        if matches!(tag, b'R' | b'C') {
            p = names.next().context("git rename destination")?;
        }
        let path = text(p);
        if rules.excluded(&path) {
            continue;
        }
        let st = stats.remove(&path).context("missing git numstat record")?;
        insertions += st.adds.unwrap_or(0);
        deletions += st.dels.unwrap_or(0);
        let status = match tag {
            b'A' => "added",
            b'D' => "deleted",
            b'R' => "renamed",
            b'C' => "copied",
            b'T' => "typechange",
            _ => "modified",
        };
        files.push(CommitFile {
            kind: FileKind::of(&path),
            path,
            old_path: st.old.filter(|p| !rules.excluded(p)),
            status,
            additions: st.adds,
            deletions: st.dels,
            binary: st.adds.is_none(),
        });
    }
    let body = command(root, &["show", "-s", "--format=%b", &id, "--"])?;
    Ok(CommitDetail {
        entry: LogEntry {
            brief: brief(root, &id)?,
            files_changed: files.len(),
            insertions,
            deletions,
        },
        body: text(&body).trim_end().into(),
        parents,
        files,
    })
}
pub fn patch(root: &Path, sha: &str, paths: &[String], per_file: usize, total: usize) -> Result<CommitPatch> {
    let id = commit_id(root, sha)?;
    if paths.is_empty() {
        return Ok(CommitPatch { text: String::new(), truncated: false });
    }
    let parents = parent_ids(root, &id)?;
    let mut args = vec![
        "diff-tree",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--root",
        "--no-commit-id",
        "-r",
        "-M",
        "-p",
    ];
    if let Some(p) = parents.first() {
        args.push(p);
    }
    args.extend([id.as_str(), "--"]);
    args.extend(paths.iter().map(String::as_str));
    Ok(clip(&text(&command(root, &args)?), per_file, total))
}
fn head(s: &str, limit: usize) -> (&str, bool) {
    if s.len() <= limit {
        return (s, false);
    }
    let mut end = limit;
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    let end = s[..end].rfind('\n').map_or(end, |at| at + 1);
    (&s[..end], true)
}
fn clip(raw: &str, per_file: usize, total: usize) -> CommitPatch {
    let starts: Vec<usize> = raw
        .match_indices("diff --git ")
        .map(|(at, _)| at)
        .filter(|&at| at == 0 || raw.as_bytes()[at - 1] == b'\n')
        .collect();
    let mut out = String::new();
    let mut truncated = false;
    for (n, &start) in starts.iter().enumerate() {
        let end = starts.get(n + 1).copied().unwrap_or(raw.len());
        let file = &raw[start..end];
        if file.contains("PRIVATE KEY-----") || file.contains("PRIVATE KEY BLOCK-----") {
            let first = file.find('\n').map_or(file, |at| &file[..=at]);
            out.push_str(first);
            out.push_str("[private key content withheld]\n");
            continue;
        }
        let (part, cut) = head(file, per_file);
        if out.len() + part.len() > total {
            out.push_str(&format!("[{} more files omitted]\n", starts.len() - n));
            truncated = true;
            break;
        }
        out.push_str(part);
        if cut {
            out.push_str("[diff truncated]\n");
            truncated = true;
        }
    }
    CommitPatch { text: out, truncated }
}
