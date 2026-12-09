use super::*;
use crate::refs::{extracted::Contributions, index::RefIndex};

struct Previous {
    repo: Arc<Repo>,
    refs: Arc<RefIndex>,
    plugins: Arc<Contributions>,
    snapshot: Snapshot,
    report: Arc<DriftReport>,
}

impl Previous {
    fn affected(
        &self,
        index: &Index,
        snapshot: &Snapshot,
        policy_changed: bool,
    ) -> Option<HashSet<Arc<str>>> {
        let repo = &index.repo;
        if !snapshot.complete
            || !self.report.complete
            || self.snapshot.head != snapshot.head
            || self.repo.root != repo.root
            || self.repo.git_available != repo.git_available
            || !self.repo.settings.same_scan_as(&repo.settings)
        {
            return None;
        }
        let mut changed = HashSet::<&str>::new();
        let mut topology = self.repo.dirs.keys().ne(repo.dirs.keys());
        let mut names = policy_changed
            || self.plugins.len() != index.contributions.len()
            || self.plugins.iter().any(|(id, p)| {
                index
                    .contributions
                    .get(id)
                    .is_none_or(|q| !Arc::ptr_eq(p, q))
            });
        for f in &self.repo.files {
            let next = repo.file(&f.path);
            topology |= next.is_none();
            if next.is_none_or(|n| {
                n.identity != f.identity
                    || n.kind != f.kind
                    || managed(repo, n) != managed(&self.repo, f)
            }) {
                changed.insert(&f.path);
                names |= f.kind != FileKind::Doc || next.is_some_and(|n| n.kind != FileKind::Doc);
            }
        }
        for f in &repo.files {
            if self.repo.file(&f.path).is_none() {
                topology = true;
                changed.insert(&f.path);
                names |= f.kind != FileKind::Doc;
            }
        }
        for p in self.snapshot.dirty.symmetric_difference(&snapshot.dirty) {
            changed.insert(p);
            names |= repo.file(p).is_none_or(|f| f.kind != FileKind::Doc);
        }
        let mut affected = HashSet::new();
        for f in repo
            .files
            .iter()
            .filter(|f| f.kind == FileKind::Doc && managed(repo, f))
        {
            let p = f.path.as_ref();
            let refs = index.refs.outbound_file(p);
            if changed.contains(p)
                || refs != self.refs.outbound_file(p)
                || refs.iter().any(|r| {
                    r.target.as_deref().is_some_and(|t| changed.contains(t))
                        || topology && paths::broken(r).is_some()
                })
                || names && index.docs.source(p).is_some_and(|s| s.contains('`'))
            {
                affected.insert(f.path.clone());
            }
        }
        for doc in &self.report.docs {
            if doc
                .findings
                .iter()
                .filter_map(DriftFinding::subject)
                .any(|p| changed.contains(p))
                && let Some(f) = repo.file(&doc.path)
            {
                affected.insert(f.path.clone());
            }
        }
        Some(affected)
    }
}

#[derive(Default)]
pub struct DriftCache {
    previous: Option<Previous>,
    history: HistoryCache,
}

impl DriftCache {
    pub fn refresh(&mut self, index: &Index, cancel: &AtomicBool) -> Result<Arc<DriftReport>> {
        let repo = &index.repo;
        let git = History {
            root: &repo.root,
            limits: Limits::default(),
            cancel,
        };
        let snapshot = Snapshot::read(&git, repo);
        let last = self.previous.take();
        let previous = last.as_ref();
        let mut history = std::mem::take(&mut self.history);
        if previous.is_none_or(|p| p.repo.root != repo.root || p.snapshot.head != snapshot.head) {
            history = HistoryCache::default();
        }
        let mut policy_changed = false;
        for (path, allowed) in &mut history.deleted {
            let next = names::eligible_deleted(repo, path);
            policy_changed |= next != *allowed;
            *allowed = next;
        }
        let affected = previous.and_then(|p| p.affected(index, &snapshot, policy_changed));
        let mut report = evaluate(index, &git, &snapshot, &mut history, |p| {
            affected.as_ref().is_none_or(|set| set.contains(p))
        })?;
        if let (Some(set), Some(old)) = (&affected, previous) {
            if report.complete {
                report.docs.extend(
                    old.report
                        .docs
                        .iter()
                        .filter(|d| {
                            !set.contains(d.path.as_str())
                                && repo
                                    .file(&d.path)
                                    .is_some_and(|f| f.kind == FileKind::Doc && managed(repo, f))
                        })
                        .cloned(),
                );
                report.docs.sort_unstable_by(|a, b| a.path.cmp(&b.path));
            } else {
                history = HistoryCache::default();
                report = evaluate(index, &git, &snapshot, &mut history, |_| true)?;
            }
        }
        anyhow::ensure!(!cancel.load(Ordering::Relaxed), "superseded generation");
        let report = Arc::new(report);
        if report.complete {
            self.history = history;
        }
        self.previous = Some(Previous {
            repo: repo.clone(),
            refs: index.refs.clone(),
            plugins: index.contributions.clone(),
            snapshot,
            report: report.clone(),
        });
        Ok(report)
    }
}
