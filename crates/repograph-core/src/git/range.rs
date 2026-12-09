use super::{runner::git_cmd, status};
use crate::{config::ScanRules, drift::DriftCommit};
use anyhow::{Context, Result, ensure};
use rustix::fs::{OFlags, fcntl_getfl, fcntl_setfl};
use std::{collections::{HashMap, HashSet}, io::{ErrorKind, Read}, path::Path, process::Stdio, sync::{Arc, atomic::{AtomicBool, Ordering}}, time::{Duration, Instant}};

const FORMAT: &str = "--format=%x00%H%x00%h%x00%aI%x00%s";
#[derive(Clone, Copy)]
pub(crate) struct Limits { pub timeout: Duration, pub bytes: usize }
impl Default for Limits {
    fn default() -> Self { Self { timeout: Duration::from_secs(10), bytes: 16 << 20 } }
}
pub(crate) struct History<'a> { pub root: &'a Path, pub limits: Limits, pub cancel: &'a AtomicBool }
fn revision(id: &str) -> Result<&str> {
    ensure!(matches!(id.len(), 40 | 64) && id.bytes().all(|b| b.is_ascii_hexdigit()), "invalid Git object name");
    Ok(id)
}
impl History<'_> {
    fn run(&self, args: &[&str]) -> Result<Vec<u8>> {
        ensure!(!self.cancel.load(Ordering::Relaxed), "superseded generation");
        let deadline = Instant::now() + self.limits.timeout;
        let cap = self.limits.bytes;
        let mut child = git_cmd(self.root, args)?.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()?;
        let result = (|| {
            let mut pipe = child.stdout.take().expect("piped Git output");
            fcntl_setfl(&pipe, fcntl_getfl(&pipe)? | OFlags::NONBLOCK)?;
            let mut output = Vec::new();
            let mut chunk = [0; 16384];
            loop {
                let left = deadline.saturating_duration_since(Instant::now());
                ensure!(!left.is_zero() && !self.cancel.load(Ordering::Relaxed), "Git history interrupted");
                let n = chunk.len().min(cap - output.len() + 1);
                match pipe.read(&mut chunk[..n]) {
                    Ok(0) => if let Some(status) = child.try_wait()? {
                        ensure!(status.success(), "Git history unavailable");
                        return Ok(output);
                    },
                    Ok(n) => {
                        ensure!(n <= cap - output.len(), "Git output limit exceeded");
                        output.extend_from_slice(&chunk[..n]);
                        continue;
                    }
                    Err(e) if e.kind() == ErrorKind::Interrupted => continue,
                    Err(e) if e.kind() == ErrorKind::WouldBlock => (),
                    Err(e) => return Err(e.into()),
                }
                std::thread::sleep(left.min(Duration::from_micros(500)));
            }
        })();
        if result.is_err() {
            let _ = child.kill();
            child.wait()?;
        }
        result
    }
    pub fn snapshot(&self, rules: &ScanRules) -> Result<(Option<String>, HashSet<String>)> {
        let (head, changes) = status::snapshot(&self.run(status::STATUS)?, rules)?;
        Ok((head, changes.into_iter().map(|c| c.path).collect()))
    }
    pub fn head(&self) -> Result<Option<String>> {
        let bytes = self.run(&["rev-parse", "--revs-only", "HEAD", "--"])?;
        Ok(std::str::from_utf8(&bytes)?.lines().next().map(revision).transpose()?.map(String::from))
    }
    pub fn last(&self, head: &str, path: &str) -> Result<Option<DriftCommit>> {
        single(&self.run(&["log", "-1", "-z", FORMAT, revision(head)?, "--", path])?)
    }
    pub fn moves(&self, head: &str) -> Result<Moves> {
        let head = revision(head)?;
        let boundary = self.run(&["log","--skip=19999","-1","--format=%P",head,"--"])?;
        let excluded = std::str::from_utf8(&boundary)?.split_ascii_whitespace().map(|p| revision(p).map(|p| format!("^{p}"))).collect::<Result<Vec<_>>>()?;
        let mut args = vec!["log", "--topo-order", "--no-ext-diff", "--no-textconv", "-M", "--max-count=20000", "--name-status", "--diff-filter=RD", "-z", FORMAT, head];
        args.extend(excluded.iter().map(String::as_str));
        args.push("--");
        let bytes = self.run(&args)?;
        let mut moves = Moves::default();
        let mut rank = 0;
        let mut previous = None;
        records(&bytes, |commit, row, fields| {
            if previous.as_ref().is_none_or(|c| !Arc::ptr_eq(c,commit)) {
                rank += 1;
                previous = Some(commit.clone());
            }
            let event = |dest: Option<&str>| Move { target: dest.map(str::to_owned), commit: commit.clone(), rank };
            let path = fields.next().context("missing changed path")?;
            let dest = if row.starts_with('R') { Some(fields.next().context("missing renamed path")?) } else { None };
            if let Some(dest) = dest {
                let (mut a, mut b) = (path, dest);
                while let (Some((pa, na)), Some((pb, nb))) = (a.rsplit_once('/'), b.rsplit_once('/')) {
                    if na != nb { break; }
                    a = pa; b = pb;
                    let events = moves.dirs.entry(a.to_owned()).or_default();
                    match events.last_mut().filter(|e| e.rank == rank) {
                        Some(e) if e.target.as_deref() != Some(b) => e.target = None,
                        Some(_) => (),
                        None => events.push(event(Some(b))),
                    }
                }
            }
            moves.files.entry(path.to_owned()).or_default().push(event(dest));
            Ok(())
        })?;
        Ok(moves)
    }
    pub fn stats(&self, since: &str, head: &str, paths: &[&str]) -> Result<HashMap<String, Stats>> {
        let range = format!("{}..{}", revision(since)?, revision(head)?);
        let mut args = vec!["log", "--no-renames", "--no-ext-diff", "--no-textconv", "--numstat", "-z", FORMAT, &range, "--"];
        args.extend_from_slice(paths);
        let mut out = HashMap::new();
        records(&self.run(&args)?, |commit, row, _| {
            let mut parts = row.splitn(3, '\t');
            let mut count = || -> Result<usize> { let n = parts.next().context("missing count")?; Ok(if n == "-" { 0 } else { n.parse()? }) };
            let lines = count()? + count()?;
            let path = parts.next().context("missing path")?;
            let item = out.entry(path.to_owned()).or_insert_with(|| Stats { last: commit.clone(), commits: 0, lines: 0 });
            item.commits += 1; item.lines += lines;
            Ok(())
        })?;
        Ok(out)
    }
    pub fn changed_paths(&self, since: &str) -> Result<Vec<(String,bool)>> {
        let bytes = self.run(&["diff","--no-renames","--raw","--diff-filter=MDT","-z",revision(since)?,"--"])?;
        let mut fields = bytes.split(|&b| b == 0);
        let mut paths = Vec::new();
        while let Some(record) = fields.next().filter(|r| !r.is_empty()) {
            let path = fields.next().context("missing changed file path")?;
            if record.starts_with(b":100") && let Ok(path) = std::str::from_utf8(path) {
                paths.push((path.to_owned(),record.ends_with(b" D")));
            }
        }
        Ok(paths)
    }
    pub fn public_text(&self, since: &str, path: &str) -> Result<bool> {
        let bytes = self.run(&["cat-file","blob",&format!("{}:{path}",revision(since)?)])?;
        if bytes.contains(&0) || std::str::from_utf8(&bytes).is_err() { return Ok(false); }
        let mut blob = bytes.as_slice();
        Ok(!crate::scan::private_stream(|buf| blob.read(buf), || Ok(bytes.len() as u64))?)
    }
    pub fn removed(&self, since: &str, paths: &[&str], mut visit: impl FnMut(&str, &str)) -> Result<()> {
        let mut args = vec!["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--src-prefix=a/", "--dst-prefix=b/", "-U0", revision(since)?, "--"];
        args.extend_from_slice(paths);
        let bytes = self.run(&args)?;
        let mut path = String::new();
        let mut in_hunk = false;
        for line in String::from_utf8_lossy(&bytes).lines() {
            if line.starts_with("diff --git ") { path.clear(); in_hunk = false; }
            else if line.starts_with("@@ ") { in_hunk = true; }
            else if !in_hunk && let Some(header) = line.strip_prefix("--- ") { path = diff_path(header.trim_end_matches('\t'))?; }
            else if in_hunk && !path.is_empty() && let Some(text) = line.strip_prefix('-') { visit(&path, text); }
        }
        Ok(())
    }
    pub fn pickaxe(&self, since: &str, head: &str, name: &str, path: &str) -> Result<Option<DriftCommit>> {
        let range = format!("{}..{}", revision(since)?, revision(head)?);
        single(&self.run(&["log", "--no-ext-diff", "--no-textconv", "-1", "-z", FORMAT, &format!("-S{name}"), &range, "--", path])?)
    }
}
fn diff_path(header: &str) -> Result<String> {
    if !header.starts_with('"') { return Ok(header.strip_prefix("a/").unwrap_or("").to_owned()); }
    let mut src = header.strip_prefix('"').and_then(|s| s.strip_suffix('"')).context("incomplete quoted path")?.bytes();
    let mut out = Vec::new();
    while let Some(b) = src.next() {
        out.push(if b == b'\\' { match src.next().context("incomplete path escape")? {
            b'n' => b'\n', b't' => b'\t', b'r' => b'\r', b'b' => 8, b'f' => 12, b'a' => 7, b'v' => 11,
            c @ b'0'..=b'3' => { let mut n = c - b'0'; for _ in 0..2 { let d = src.next().filter(|x| (b'0'..=b'7').contains(x)).context("bad path escape")?; n = n*8 + (d-b'0'); } n },
            c => c,
        }} else { b });
    }
    Ok(String::from_utf8(out)?.strip_prefix("a/").unwrap_or("").to_owned())
}
type Fields<'a> = std::str::Split<'a, char>;
fn header(fields: &mut Fields<'_>) -> Result<DriftCommit> {
    let mut take = || fields.next().context("incomplete commit");
    Ok(DriftCommit { sha: revision(take()?)?.into(), short: take()?.into(), date: take()?.into(), subject: take()?.into() })
}
fn single(bytes: &[u8]) -> Result<Option<DriftCommit>> {
    if bytes.is_empty() { return Ok(None); }
    let text = String::from_utf8_lossy(bytes);
    Ok(Some(header(&mut text.trim_start_matches('\0').split('\0'))?))
}
fn records(bytes: &[u8], mut visit: impl FnMut(&Arc<DriftCommit>, &str, &mut Fields<'_>) -> Result<()>) -> Result<()> {
    let text = String::from_utf8_lossy(bytes);
    let mut fields = text.strip_suffix('\0').unwrap_or(&text).split('\0');
    let mut commit = None;
    if bytes.is_empty() { return Ok(()); }
    while let Some(row) = fields.next() {
        if row.is_empty() { commit = Some(Arc::new(header(&mut fields)?)); }
        else { visit(commit.as_ref().context("missing commit")?, row.strip_prefix('\n').unwrap_or(row), &mut fields)?; }
    }
    Ok(())
}
pub(crate) struct Move { pub target: Option<String>, pub commit: Arc<DriftCommit>, pub rank: usize }
#[derive(Default)]
pub(crate) struct Moves {
    pub files: HashMap<String, Vec<Move>>,
    pub dirs: HashMap<String, Vec<Move>>,
}
pub(crate) struct Stats { pub last: Arc<DriftCommit>, pub commits: usize, pub lines: usize }
