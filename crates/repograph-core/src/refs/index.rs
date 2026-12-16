use super::{
    extract::{Candidate, candidates, resolve_all},
    resolve::{Roots, existing},
};
use crate::{api::*, kinds::extension, paths::parents, scan::Repo};
use anyhow::{Context, Result};
use rayon::prelude::*;
use std::{borrow::Cow, cmp::Reverse, collections::BTreeMap, sync::Arc};
use crate::scan::CONTENT_LIMIT as LIMIT;
#[derive(Default)]
struct TargetRefs {
    rows: Vec<usize>,
    ephemeral: usize,
    hard: usize,
}
#[derive(Clone, Copy)]
pub(crate) struct Grade {
    pub source: RefSource,
    pub hard: bool,
}
pub(crate) fn source_role(noisy: bool, role: Option<ZoneRole>) -> RefSource {
    if noisy || role == Some(ZoneRole::Ephemeral) { RefSource::Ephemeral }
    else if matches!(role, Some(ZoneRole::Experiment | ZoneRole::Tool | ZoneRole::Archive)) { RefSource::Informal }
    else { RefSource::Official }
}
impl Grade {
    pub(crate) fn new(source: RefSource, kind: FileKind, r: &Ref) -> Self {
        let source = if source == RefSource::Official && r.strength == Some(super::extracted::Strength::Informal) { RefSource::Informal } else { source };
        let hard = source == RefSource::Official && (matches!(kind, FileKind::Code | FileKind::Data) || r.kind != RefKind::Mention);
        Self { source, hard }
    }
}
#[derive(Clone, Copy, Eq, Ord, PartialEq, PartialOrd)]
enum SourceScan {
    Analysed,
    Skipped(RefSkipReason),
}
pub struct Usage {
    pub used: bool,
    pub via_dir: usize,
    pub ephemeral_refs: usize,
    pub inbound: usize,
}

pub struct RefIndex {
    all: Vec<Ref>,
    grades: Vec<Grade>,
    by_target: BTreeMap<Arc<str>, TargetRefs>,
    pub(crate) scope: Arc<RefScope>,
    pub(super) resolvers: Arc<super::declarative::Resolvers>,
    lexed: Vec<Option<Arc<[Candidate]>>>,
}
impl RefIndex {
    pub fn iter(&self) -> impl Iterator<Item = &Ref> {
        self.all.iter()
    }
    #[cfg(test)]
    pub(super) fn records(&self) -> &[Ref] {
        &self.all
    }
    pub fn outbound_file(&self, path: &str) -> &[Ref] {
        let from = self.all.partition_point(|r| r.from.as_ref() < path);
        let n = self.all[from..].partition_point(|r| r.from.as_ref() == path);
        &self.all[from..from + n]
    }
    pub fn scan(repo: &Repo) -> Result<Self> {
        Self::scan_sources(repo, |_| None, Vec::new(), None, false)
    }
    pub(crate) fn scan_with<'a>(
        repo: &Repo,
        cached: impl Fn(&str) -> Option<&'a str> + Sync,
        previous: Option<(&Repo, &RefIndex)>,
    ) -> Result<Self> {
        Self::scan_sources(repo, cached, Vec::new(), previous, true)
    }

    fn scan_sources<'a>(repo: &Repo, cached: impl Fn(&str) -> Option<&'a str> + Sync,
        edges: Vec<Ref>, previous: Option<(&Repo, &RefIndex)>, remember: bool) -> Result<Self> {
        use RefSkipReason::{Extension, TooLarge};
        use SourceScan::{Analysed, Skipped};
        let roots = Roots::new(repo);
        let rules = &repo.settings.config.references;
        let previous = previous.filter(|(old, _)| {
            let old_rules = &old.settings.config.references;
            old.root == repo.root && old_rules.extensions == rules.extensions && old_rules.patterns.len() == rules.patterns.len()
                && old_rules.patterns.iter().zip(&rules.patterns).all(|(a,b)| a.id == b.id && a.regex.0.as_str() == b.regex.0.as_str() && a.extensions == b.extensions)
        });
        let batches: Result<Vec<_>> = repo
            .files
            .par_iter()
            .map(|f| {
                if f.is_linked() || f.private_key || repo.settings.is_metadata(&f.path) {
                    return Ok((Vec::new(), None, None));
                }
                let ext = extension(&f.path);
                let builtin = rules.extensions.iter().any(|e| e.eq_ignore_ascii_case(ext));
                if !builtin && !rules.patterns.iter().any(|p| p.scans(ext, false)) {
                    return Ok((Vec::new(), Some(Skipped(Extension)), None));
                }
                if f.size > LIMIT {
                    return Ok((Vec::new(), Some(Skipped(TooLarge)), None));
                }
                if let Some(tokens) = previous.and_then(|(old, refs)| {
                    let old = old.file(&f.path)?;
                    refs.lexed.get(old.ordinal)?.as_ref().filter(|_| old.identity == f.identity)
                }) {
                    return Ok((resolve_all(repo, &f.path, tokens, &roots), Some(Analysed), Some(tokens.clone())));
                }
                let parse = |text: &str| {
                    let tokens = candidates(repo, &f.path, text, builtin);
                    let resolved = resolve_all(repo, &f.path, &tokens, &roots);
                    (resolved, Some(Analysed), remember.then(|| tokens.into()))
                };
                if let Some(md) = cached(&f.path) {
                    return Ok(if md.len() <= LIMIT as usize {
                        parse(md)
                    } else {
                        (Vec::new(), Some(Skipped(TooLarge)), None)
                    });
                }
                let bytes = match repo.read_limited(f, LIMIT + 1) {
                    Err(e)
                        if crate::error::vanished(&e)
                            || repo.settings.is_unit_manifest(&f.path) =>
                    {
                        return Ok((Vec::new(), None, None));
                    }
                    r => r.with_context(|| format!("read reference source {}", f.path))?,
                };
                if bytes.len() as u64 > LIMIT {
                    return Ok((Vec::new(), Some(Skipped(TooLarge)), None));
                }
                Ok(parse(&String::from_utf8_lossy(&bytes)))
            })
            .collect();
        let batches = batches?;
        let mut all = Vec::with_capacity(edges.len() + batches.iter().map(|(refs, _, _)| refs.len()).sum::<usize>());
        let mut lexed = Vec::with_capacity(if remember { batches.len() } else { 0 });
        let mut counts = BTreeMap::new();
        for (f, (batch, scan, tokens)) in repo.files.iter().zip(batches) {
            if remember { lexed.push(tokens); }
            if !f.noise
                && let Some(scan) = scan
                && (scan == Analysed || matches!(f.kind, FileKind::Doc | FileKind::Code | FileKind::Data))
            {
                let ext = extension(&f.path);
                let ext = if ext.bytes().any(|c| c.is_ascii_uppercase()) {
                    Cow::Owned(ext.to_ascii_lowercase())
                } else {
                    Cow::Borrowed(ext)
                };
                *counts.entry((ext, scan)).or_insert(0) += 1;
            }
            all.extend(batch);
        }
        let mut scope = RefScope::default();
        for ((ext, scan), files) in counts {
            let ext = ext.into_owned();
            match scan {
                Analysed => scope.analysed.push(AnalysedSource { ext, files }),
                Skipped(reason) => scope.skipped.push(SkippedSource { ext, files, reason }),
            }
        }
        scope.analysed.sort_by_key(|row| Reverse(row.files));
        scope.skipped.sort_by_key(|row| Reverse(row.files));
        if !edges.is_empty() {
            all.extend(Self::novel(&all, edges));
            Self::order(&mut all);
        }
        let mut result = Self::from_rows(repo, all, Arc::new(scope), roots.resolvers);
        result.lexed = lexed;
        Ok(result)
    }

    pub(crate) fn project_moves(&self, repo: &mut Repo, moves: &[(usize, &str)]) -> Result<Vec<(usize, anyhow::Error)>> {
        let files = &mut repo.inventory_mut().files;
        anyhow::ensure!(self.lexed.len() == files.len() && moves.iter().all(|(ordinal, _)| *ordinal < files.len()),
            crate::error::conflict(crate::tr!("repair.stale")));
        let old: Vec<Arc<str>> = moves.iter().map(|(ordinal, dest)| std::mem::replace(&mut files[*ordinal].path, (*dest).into())).collect();
        files.sort_unstable_by(|a, b| a.path.cmp(&b.path));
        let roots = Roots::new(repo);
        let mut shadowing: BTreeMap<usize, anyhow::Error> = BTreeMap::new();
        for file in &repo.files {
            let Some(tokens) = &self.lexed[file.ordinal] else { continue; };
            let before = self.outbound_file(&file.path);
            let moved = |r: &Ref| r.target.as_ref().is_some_and(|t| old.contains(t));
            if before.iter().all(moved) { continue; }
            let after = resolve_all(repo, &file.path, tokens, &roots);
            for r in before.iter().filter(|r| matches!(r.target_type, TargetType::File | TargetType::Dir) && !moved(r)) {
                let pos = after.partition_point(|row| (row.line, row.col) < (r.line, r.col));
                if after.get(pos) != Some(r) {
                    let error = crate::error::invalid(crate::tr!("repair.unresolved", path = r.from, line = r.line));
                    let culprit = after.get(pos).and_then(|row| row.target.as_deref()).and_then(|t| moves.iter().position(|(_, dest)| *dest == t));
                    let Some(culprit) = culprit else { return Err(error); };
                    shadowing.entry(culprit).or_insert(error);
                }
            }
        }
        let files = &mut repo.inventory_mut().files;
        if !shadowing.is_empty() {
            for file in files.iter_mut() {
                if let Some(n) = moves.iter().position(|(ordinal, _)| *ordinal == file.ordinal) { file.path = old[n].clone(); }
            }
            files.sort_unstable_by(|a, b| a.path.cmp(&b.path));
            return Ok(shadowing.into_iter().collect());
        }
        for (n, file) in files.iter_mut().enumerate() { file.ordinal = n; }
        Ok(Vec::new())
    }

    pub fn scan_cached(repo: &Repo) -> Result<Arc<Self>> {
        Ok(Arc::new(Self::scan_sources(repo, |_| None, super::extracted::cached_edges(repo)?, None, false)?))
    }

    pub(crate) fn with_extracted(self: &Arc<Self>, repo: &Repo, plugins: &super::extracted::Contributions) -> Arc<Self> {
        let mut edges = Vec::new();
        for plugin in plugins.values() {
            for (path, file) in &plugin.files {
                edges.extend(file.refs.iter().map(|edge| edge.resolve(repo, path, &plugin.origin)));
            }
        }
        let mut edges = Self::novel(&self.all, edges);
        if edges.is_empty() { return self.clone(); }
        edges.extend(self.all.iter().cloned());
        Self::order(&mut edges);
        Arc::new(Self::from_rows(repo, edges, self.scope.clone(), self.resolvers.clone()))
    }

    fn novel(builtins: &[Ref], mut edges: Vec<Ref>) -> Vec<Ref> {
        edges.retain(|edge| {
            let Some(target) = &edge.target else { return true; };
            let start = builtins.partition_point(|r| (&r.from, r.line) < (&edge.from, edge.line));
            !builtins[start..].iter().take_while(|r| r.from == edge.from && r.line == edge.line)
                .any(|r| r.target.as_ref() == Some(target))
        });
        edges
    }

    fn order(edges: &mut [Ref]) {
        edges.sort_by(|a, b| (&a.from, a.line, a.col, a.origin.is_some()).cmp(&(&b.from, b.line, b.col, b.origin.is_some())));
    }

    fn from_rows(repo: &Repo, all: Vec<Ref>, scope: Arc<RefScope>, resolvers: Arc<super::declarative::Resolvers>) -> Self {
        let mut grades = Vec::with_capacity(all.len());
        let mut by_target: BTreeMap<Arc<str>, TargetRefs> = BTreeMap::new();
        for rows in all.chunk_by(|a, b| a.from == b.from) {
            let f = repo.file(&rows[0].from).expect("indexed reference source");
            let role = repo.zone(f.zone).map(|(_, z)| z.role);
            let source = source_role(repo.settings.noisy_path(&f.path, false), role);
            for r in rows {
                let grade = Grade::new(source, f.kind, r);
                if let Some(target) = &r.target {
                    let refs = by_target.entry(target.clone()).or_default();
                    refs.rows.push(grades.len());
                    refs.ephemeral += usize::from(grade.source == RefSource::Ephemeral);
                    refs.hard += usize::from(grade.hard);
                }
                grades.push(grade);
            }
        }
        Self {
            all,
            grades,
            by_target,
            scope,
            resolvers,
            lexed: Vec::new(),
        }
    }

    pub(crate) fn hard(&self, path: &str) -> usize {
        self.by_target.get(path).map_or(0, |r| r.hard)
    }

    pub(crate) fn exact<'a>(&'a self, path: &str) -> impl Iterator<Item = (&'a Ref, Grade)> + 'a {
        self.by_target
            .get(path)
            .into_iter()
            .flat_map(|r| r.rows.iter().map(|&i| (&self.all[i], self.grades[i])))
    }

    pub(crate) fn target_paths<'a>(&'a self, prefix: &'a str) -> impl Iterator<Item = &'a str> {
        use std::ops::Bound::{Included, Unbounded};
        self.by_target.range::<str, _>((Included(prefix), Unbounded))
            .map(|(p, _)| p.as_ref()).take_while(move |p| p.starts_with(prefix))
    }

    pub(crate) fn via_dir(&self, path: &str) -> usize {
        parents(path)
            .filter(|p| !p.is_empty())
            .filter_map(|p| self.by_target.get(p))
            .map(|r| r.rows.len())
            .sum()
    }

    pub fn usage(&self, path: &str) -> Usage {
        let exact = self.by_target.get(path);
        let via_dir = self.via_dir(path);
        let n = exact.map_or(0, |r| r.rows.len());
        let ephemeral_refs = exact.map_or(0, |r| r.ephemeral);
        let inbound = n - ephemeral_refs;
        Usage {
            used: inbound != 0,
            via_dir,
            ephemeral_refs,
            inbound,
        }
    }

    pub fn query<'a>(&'a self, repo: &Repo, path: &'a str) -> RefsResponse<'a> {
        let ty = existing(repo, path).map_or(TargetType::Missing, |(_, ty)| ty);
        let mut inbound = Vec::new();
        let mut add = |refs: &TargetRefs, how| {
            inbound.extend(refs.rows.iter().map(|&i| RefHit {
                reference: &self.all[i],
                how,
                source: self.grades[i].source,
            }))
        };
        if let Some(ids) = self.by_target.get(path) {
            add(ids, RefMatch::Exact);
        }
        for ancestor in parents(path).filter(|p| !p.is_empty()) {
            if repo.dirs.contains_key(ancestor)
                && let Some(ids) = self.by_target.get(ancestor)
            {
                add(ids, RefMatch::ViaDir);
            }
        }
        if ty == TargetType::Dir {
            let prefix = if path.is_empty() {
                String::new()
            } else {
                format!("{path}/")
            };
            for (key, ids) in self
                .by_target
                .range::<str, _>((
                    std::ops::Bound::Included(prefix.as_str()),
                    std::ops::Bound::Unbounded,
                ))
                .take_while(|(k, _)| k.starts_with(&prefix))
            {
                if key.as_ref() != path {
                    add(ids, RefMatch::Inside);
                }
            }
        }
        inbound.sort_by_cached_key(|hit| {
            let r = hit.reference;
            let noise = repo.file(&r.from).is_some_and(|f| f.noise);
            (noise, &r.from, r.line, r.col)
        });
        let outbound = if ty == TargetType::Dir && !path.is_empty() {
            let prefix = format!("{path}/");
            let i = self
                .all
                .partition_point(|r| r.from.as_ref() < prefix.as_str());
            self.all[i..]
                .iter()
                .take_while(|r| r.from.starts_with(&prefix))
                .collect()
        } else if path.is_empty() {
            self.all.iter().collect()
        } else {
            let i = self.all.partition_point(|r| r.from.as_ref() < path);
            self.all[i..]
                .iter()
                .take_while(|r| r.from.as_ref() == path)
                .collect()
        };
        RefsResponse {
            path,
            ty,
            inbound,
            outbound,
        }
    }
}
