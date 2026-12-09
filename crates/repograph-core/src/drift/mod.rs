mod cache;
pub use cache::DriftCache;
mod names;
mod paths;
mod word_scan;
pub use paths::rewrite;
use crate::{api::{CatalogFile, FileKind, JobState, Ref}, git::range::{History, Limits, Stats}, index::Index, refs::deps::{dependency, managed}, scan::Repo};
use anyhow::Result;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{collections::{BTreeMap, BTreeSet, HashMap, HashSet}, path::Path, sync::{Arc, atomic::{AtomicBool, Ordering}}};

#[derive(Clone, Debug, Serialize)]
pub struct DriftCommit { pub sha: String, pub short: String, pub date: String, pub subject: String }
#[derive(Clone, Debug, Serialize)]
pub struct Evidence { pub commit: Option<Arc<DriftCommit>>, pub path: String, pub text: String }
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DriftFinding {
    Renamed { line: usize, col: usize, raw: String, old_path: String, new_path: String, replacement: String, commit: Option<Arc<DriftCommit>> },
    Gone { line: usize, col: usize, raw: String, old_path: String, commit: Option<Arc<DriftCommit>> },
    RemovedName { line: usize, name: String, evidence: Evidence },
    ChangedAfter { line: usize, target: String, commits: usize, lines: usize, last: Arc<DriftCommit> },
}
impl DriftFinding {
    pub fn line(&self) -> usize { match self { Self::Renamed {line,..}|Self::Gone {line,..}|Self::RemovedName {line,..}|Self::ChangedAfter {line,..} => *line } }
    fn subject(&self) -> Option<&str> { match self { Self::Renamed {new_path,..} => Some(new_path), Self::ChangedAfter {target,..} => Some(target), Self::RemovedName {evidence,..} => Some(&evidence.path), _ => None } }
}
#[derive(Clone, Debug, Serialize)]
pub struct DocDrift { pub path: String, pub title: String, pub sha256: Option<String>, pub since: Option<Arc<DriftCommit>>, pub basis: String, pub findings: Vec<DriftFinding> }
#[derive(Clone, Debug, Serialize)]
pub struct DriftReport { pub state: JobState, pub git: bool, pub complete: bool, pub docs: Vec<DocDrift>, pub dismissed: usize }
impl DriftReport {
    pub fn empty(state: JobState, git: bool) -> Self { Self { state, git, complete: state == JobState::Ready, docs: Vec::new(), dismissed: 0 } }
    pub fn visible<'a>(&'a self, catalog: &CatalogFile, path: Option<&str>) -> impl Serialize + 'a {
        #[derive(Serialize)]
        struct View<'a> { state: JobState, git: bool, complete: bool, docs: Vec<&'a DocDrift>, dismissed: usize }
        let mut dismissed = 0;
        let docs = self.docs.iter().filter(|d| path.is_none_or(|p| d.path == p)).filter(|d| {
            if catalog.docs.get(&d.path).and_then(|m| m.drift_ack.as_ref()) == Some(&d.basis) { dismissed += 1; false } else { true }
        }).collect();
        View { state: self.state, git: self.git, complete: self.complete, docs, dismissed }
    }
}
pub fn head(root: &Path) -> Result<Option<String>> { History { root, limits: Limits::default(), cancel: &AtomicBool::new(false) }.head() }
pub fn report(index: &Index, doc: Option<&str>, cancel: &AtomicBool) -> Result<DriftReport> { compute(index, doc, cancel, Limits::default()) }
fn partial<T: Default>(result: Result<T>, complete: &mut bool) -> T { result.unwrap_or_else(|_| { *complete = false; T::default() }) }
fn linked<'a>(repo: &'a Repo, r: &'a Ref) -> Option<&'a str> {
    dependency(repo, r)?;
    let f = repo.file(r.target.as_deref()?)?;
    (f.kind != FileKind::Doc).then_some(&f.path)
}
struct Pending<'a> { path: &'a str, findings: Vec<DriftFinding>, names: Vec<(usize, String)>, links: BTreeSet<(usize, &'a str)> }
fn compute(index: &Index, doc: Option<&str>, cancel: &AtomicBool, limits: Limits) -> Result<DriftReport> {
    let git = History { root: &index.repo.root, limits, cancel };
    let snapshot = Snapshot::read(&git, &index.repo);
    evaluate(index, &git, &snapshot, &mut HistoryCache::default(), |p| doc.is_none_or(|d| d == p))
}

struct Snapshot { head: Option<String>, dirty: HashSet<String>, complete: bool }
impl Snapshot {
    fn read(git: &History<'_>, repo: &Repo) -> Self {
        let mut complete = true;
        let (head, dirty) = if repo.git_available { partial(git.snapshot(&repo.settings.config.scan), &mut complete) } else { Default::default() };
        Self { head, dirty, complete }
    }
}

#[derive(Default)]
struct HistoryCache {
    moves: Option<crate::git::range::Moves>,
    deleted: HashMap<String, bool>,
}

fn evaluate(index: &Index, git: &History<'_>, snapshot: &Snapshot, cache: &mut HistoryCache, select: impl Fn(&str) -> bool) -> Result<DriftReport> {
    let repo = &index.repo;
    let cancel = git.cancel;
    let Snapshot { head, dirty, complete } = snapshot;
    let mut report = DriftReport::empty(JobState::Ready, repo.git_available);
    report.complete = *complete;
    let mut pending = Vec::new();
    let mut missing = HashSet::new();
    for f in repo.files.iter().filter(|f| f.kind == FileKind::Doc && managed(repo, f) && select(&f.path)) {
        anyhow::ensure!(!cancel.load(Ordering::Relaxed), "superseded generation");
        let path = f.path.as_ref();
        let clean = head.is_some() && !dirty.contains(path);
        let mut item = Pending { path, findings: Vec::new(), names: Vec::new(), links: BTreeSet::new() };
        let refs = index.refs.outbound_file(path);
        for r in refs {
            if let Some(old) = paths::broken(r) {
                let moves = cache.moves.get_or_insert_with(|| head.as_ref().map(|h| partial(git.moves(h), &mut report.complete)).unwrap_or_default());
                item.findings.push(paths::finding(repo, moves, r, old));
            } else if clean && let Some(target) = linked(repo, r) { item.links.insert((r.line, target)); }
        }
        if clean && let Some(source) = index.docs.source(path) { item.names = names::spans(source, refs); missing.extend(item.names.iter().map(|(_,n)| n.clone())); }
        if !(item.names.is_empty() && item.links.is_empty() && item.findings.is_empty()) { pending.push(item); }
    }
    names::exclude_present(index, &mut missing, cancel, &mut report.complete)?;
    let mut groups = BTreeMap::<Option<String>, (Option<Arc<DriftCommit>>, Vec<Pending<'_>>)>::new();
    for mut item in pending {
        item.names.retain(|(_,n)| missing.contains(n));
        if item.names.is_empty() && item.links.is_empty() && item.findings.is_empty() { continue; }
        let since = head.as_ref().and_then(|h| partial(git.last(h, item.path), &mut report.complete)).map(Arc::new);
        groups.entry(since.as_ref().map(|c| c.sha.clone())).or_insert_with(|| (since, Vec::new())).1.push(item);
    }
    for (since_id, (since, items)) in groups {
        anyhow::ensure!(!cancel.load(Ordering::Relaxed), "superseded generation");
        let mut stats = HashMap::<String,Stats>::new();
        let mut removed = HashMap::new();
        if let (Some(id), Some(head)) = (since_id, head) && id != *head {
            let targets: Vec<_> = items.iter().flat_map(|item| item.links.iter().map(|(_,p)| *p)).collect::<BTreeSet<_>>().into_iter().collect();
            for paths in targets.chunks(128) { stats.extend(partial(git.stats(&id, head, paths), &mut report.complete)); }
        }
        if let (Some(since), Some(head)) = (&since, head) {
            let names = items.iter().flat_map(|i| i.names.iter().map(|(_,n)| n.as_str())).collect::<HashSet<_>>();
            if !names.is_empty() { removed = names::evidence(git, repo, (&since.sha, head), dirty, &names, &mut cache.deleted, &mut report.complete); }
        }
        for mut item in items {
            for (line, target) in item.links { if let Some(s) = stats.get(target) && (s.commits >= 3 || s.lines >= 80) {
                item.findings.push(DriftFinding::ChangedAfter { line, target: target.into(), commits: s.commits, lines: s.lines, last: s.last.clone() });
            }}
            for (line, name) in item.names { if let Some(evidence) = removed.get(&name) { item.findings.push(DriftFinding::RemovedName {line,name,evidence:evidence.clone()}); } }
            if item.findings.is_empty() { continue; }
            item.findings.sort_by_key(DriftFinding::line);
            let f = repo.file(item.path).unwrap();
            let sha256 = repo.hash(f).map(|h| h.to_string());
            let mut digest = Sha256::new();
            digest.update(sha256.as_deref().unwrap_or(""));
            for finding in &item.findings {
                let (kind, subject, other, commit) = match finding {
                    DriftFinding::Renamed {old_path,new_path,commit,..} => ("renamed",old_path,Some(new_path.as_str()),commit.as_deref()),
                    DriftFinding::Gone {old_path,commit,..} => ("gone",old_path,None,commit.as_deref()),
                    DriftFinding::RemovedName {name,evidence,..} => ("removed_name",name,Some(evidence.path.as_str()),evidence.commit.as_deref()),
                    DriftFinding::ChangedAfter {target,last,..} => ("changed_after",target,None,Some(last.as_ref())),
                };
                serde_json::to_writer(&mut digest,&(kind,subject,other,commit.map(|c| &c.sha)))?;
                if let Some(file) = finding.subject().and_then(|p| repo.file(p)) && let Some(hash) = repo.hash(file) { digest.update(hash.0); }
            }
            report.docs.push(DocDrift { path: item.path.into(), title: index.docs.title(item.path).unwrap_or(item.path).into(), sha256, since: since.clone(), basis: hex::encode(&digest.finalize()[..8]), findings: item.findings });
        }
    }
    report.docs.sort_by(|a,b| a.path.cmp(&b.path));
    Ok(report)
}
#[cfg(test)]
mod tests;
