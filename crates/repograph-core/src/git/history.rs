use super::runner::{command, commit_id, git_cmd, head_exists, require};
use crate::{api::*, config::ScanRules, error::invalid};
use anyhow::{Context, Result};
use std::{collections::HashMap, io::{BufRead, BufReader}, path::Path, process::Stdio};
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
pub fn preview_text(value: &str) -> String {
    let value = value.trim();
    match value.char_indices().nth(320) {
        Some((end, _)) => format!("{}…", &value[..end]),
        None => value.to_owned(),
    }
}
pub fn log(
    root: &Path,
    rules: &ScanRules,
    limit: usize,
    skip: usize,
    path: Option<&str>,
) -> Result<GitLog> {
    scoped_log(root, rules, limit, skip, path, "current", "")
}

fn advance(lanes: &mut Vec<Option<String>>, sha: &str, parents: std::str::SplitAsciiWhitespace<'_>) {
    let free = |slots: &[Option<String>]| slots.iter().position(Option::is_none).unwrap_or(slots.len());
    let lane = lanes.iter().position(|s| s.as_deref() == Some(sha)).unwrap_or_else(|| free(lanes));
    if lane < lanes.len() {
        lanes[lane] = None;
    }
    for (i, parent) in parents.enumerate() {
        if lanes.iter().any(|s| s.as_deref() == Some(parent)) {
            continue;
        }
        let slot = if i == 0 { lane } else { free(lanes) };
        if slot == lanes.len() {
            lanes.push(None);
        }
        lanes[slot] = Some(parent.to_owned());
    }
    while lanes.last() == Some(&None) {
        lanes.pop();
    }
}

pub fn scoped_log(
    root: &Path,
    rules: &ScanRules,
    limit: usize,
    skip: usize,
    path: Option<&str>,
    scope: &str,
    query: &str,
) -> Result<GitLog> {
    require(root)?;
    let refs = command(root, &["for-each-ref", "--format=%(refname)%00%(objectname)%00%(symref)", "refs/heads", "refs/remotes"])?;
    let mut branches = Vec::new();
    let mut chosen = None;
    for line in refs.split(|&b| b == b'\n') {
        let Ok(line) = std::str::from_utf8(line) else { continue };
        let mut fields = line.split('\0');
        let (Some(name), Some(oid), Some("")) = (fields.next(), fields.next(), fields.next()) else { continue };
        if name == scope {
            chosen = Some(oid);
        }
        branches.push(name.to_owned());
    }
    let path = path.filter(|p| !p.is_empty());
    let query = query.trim().to_lowercase();
    let mut log = GitLog {
        commits: vec![],
        has_more: false,
        branches,
        lanes: (path.is_none() && query.is_empty()).then(Vec::new),
    };
    let limit = limit.min(200);
    let format = if query.is_empty() { "--format=%H %P" } else { "--format=%H %P%x00%an%x00%B" };
    let mut walk = vec!["log", "--topo-order", "--no-show-signature", "--no-color", "--no-notes",
        "--no-ext-diff", "--no-textconv", "-z", format];
    let count = format!("--max-count={}", skip.saturating_add(limit + 1).min(i32::MAX as usize));
    if query.is_empty() {
        walk.push(&count);
    }
    match scope {
        "current" | "all" => {
            if scope == "all" {
                walk.extend(["--branches", "--remotes"]);
            }
            if head_exists(root)? {
                walk.push("HEAD");
            } else if scope == "current" || log.branches.is_empty() {
                return Ok(log);
            }
        }
        _ => walk.extend(["--end-of-options", chosen.ok_or_else(|| invalid(crate::tr!("git.invalid_scope")))?]),
    }
    walk.push("--");
    walk.extend(path);
    let mut child = git_cmd(root, &walk)?.stdout(Stdio::piped()).stderr(Stdio::null()).spawn()?;
    let mut ids = Vec::new();
    let result = (|| -> Result<()> {
        let mut fields = BufReader::new(child.stdout.take().context("git log stdout")?).split(0);
        let mut skipped = 0;
        while let Some(line) = fields.next() {
            let line = line?;
            let mut tokens = std::str::from_utf8(&line)?.split_ascii_whitespace();
            let sha = tokens.next().context("git log id")?;
            anyhow::ensure!(sha.bytes().all(|b| b.is_ascii_hexdigit()), "invalid git log id");
            if !query.is_empty() {
                let author = fields.next().context("git log author")??;
                let message = fields.next().context("git log message")??;
                if !(query.len() >= 4 && sha.starts_with(&query))
                    && !String::from_utf8_lossy(&author).to_lowercase().contains(&query)
                    && !String::from_utf8_lossy(&message).to_lowercase().contains(&query) {
                    continue;
                }
            }
            if skipped < skip {
                skipped += 1;
                if let Some(lanes) = &mut log.lanes {
                    advance(lanes, sha, tokens);
                }
            } else if ids.len() == limit {
                log.has_more = true;
                break;
            } else {
                ids.push(sha.to_owned());
            }
        }
        Ok(())
    })();
    if result.is_err() || log.has_more {
        let _ = child.kill();
    }
    let status = child.wait()?;
    result?;
    anyhow::ensure!(log.has_more || status.success(), "git log failed: {status}");
    if ids.is_empty() {
        return Ok(log);
    }
    let mut args = vec![
        "log",
        "--no-walk=unsorted",
        "--no-show-signature",
        "--no-ext-diff",
        "--no-textconv",
        "--diff-merges=first-parent",
        "-M",
        "-z",
        "--numstat",
        "--no-color",
        "--decorate=short",
        "--format=%x00RG%x00%H%x00%h%x00%an%x00%at%x00%s%x00%<(720,trunc)%b%x00%<(720,trunc)%D%x00%P%x00",
        "--end-of-options",
    ];
    args.extend(ids.iter().map(String::as_str));
    args.push("--");
    args.extend(path);
    let bytes = command(root, &args)?;
    let fields: Vec<_> = bytes.split(|&b| b == 0).collect();
    let commits = &mut log.commits;
    let mut i = 0;
    while i < fields.len() {
        let tok = fields[i];
        i += 1;
        if tok.is_empty() {
            continue;
        }
        if tok == b"RG" {
            let record = fields.get(i..i + 8).context("git log header")?;
            commits.push(GitLogEntry {
                entry: LogEntry {
                    brief: read_brief(record)?,
                    files_changed: 0,
                    insertions: 0,
                    deletions: 0,
                },
                parents: std::str::from_utf8(record[7])?.split_ascii_whitespace().map(str::to_owned).collect(),
                body_preview: preview_text(&String::from_utf8_lossy(record[5])),
                decorations: preview_text(&String::from_utf8_lossy(record[6])),
                sample_paths: vec![],
                cached_summary: None,
            });
            i += 8;
            continue;
        }
        let line = tok.strip_prefix(b"\n").unwrap_or(tok);
        let st = stat(line, &fields, &mut i)?;
        if !rules.excluded(&st.path) {
            let row = commits.last_mut().context("stat before commit")?;
            row.entry.files_changed += 1;
            row.entry.insertions += st.adds.unwrap_or(0);
            row.entry.deletions += st.dels.unwrap_or(0);
            if row.sample_paths.len() < 4 {
                row.sample_paths.push(st.path);
            }
        }
    }
    Ok(log)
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
