use super::{
    extract::extract,
    resolve::{Roots, existing},
};
use crate::{api::*, kinds::extension, paths::parents, scan::Repo};
use anyhow::{Context, Result};
use rayon::prelude::*;
use std::{borrow::Cow, cmp::Reverse, collections::BTreeMap, sync::Arc};
const LIMIT: u64 = 2 * 1024 * 1024;
#[derive(Default)]
struct TargetRefs {
    rows: Vec<usize>,
    ephemeral: usize,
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
    all: Vec<Ref>, // sorted by source, then source position
    by_target: BTreeMap<Arc<str>, TargetRefs>,
    pub(crate) scope: Arc<RefScope>,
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
    pub(crate) fn inbound_file<'a>(&'a self, path: &'a str) -> impl Iterator<Item = &'a Ref> {
        std::iter::once(path)
            .chain(parents(path).filter(|p| !p.is_empty()))
            .filter_map(|p| self.by_target.get(p))
            .flat_map(|t| t.rows.iter().map(|&i| &self.all[i]))
    }
    pub fn scan(repo: &Repo) -> Result<Self> {
        Self::scan_with(repo, |_| None)
    }
    pub(crate) fn scan_with<'a>(
        repo: &Repo,
        cached: impl Fn(&str) -> Option<&'a str> + Sync,
    ) -> Result<Self> {
        use RefSkipReason::{Extension, TooLarge};
        use SourceScan::{Analysed, Skipped};
        let roots = Roots::new(repo);
        let rules = &repo.settings.config.references;
        let batches: Result<Vec<_>> = repo
            .files
            .par_iter()
            .map(|f| {
                if repo.settings.is_metadata(&f.path) {
                    return Ok((Vec::new(), None));
                }
                let ext = extension(&f.path);
                let builtin = rules.extensions.iter().any(|e| e.eq_ignore_ascii_case(ext));
                if !builtin && !rules.patterns.iter().any(|p| p.scans(ext, false)) {
                    return Ok((Vec::new(), Some(Skipped(Extension))));
                }
                if f.size > LIMIT {
                    return Ok((Vec::new(), Some(Skipped(TooLarge))));
                }
                if let Some(md) = cached(&f.path) {
                    return Ok(if md.len() <= LIMIT as usize {
                        (extract(repo, &f.path, md, builtin, &roots), Some(Analysed))
                    } else {
                        (Vec::new(), Some(Skipped(TooLarge)))
                    });
                }
                let bytes = match repo.read_limited(f, LIMIT + 1) {
                    Err(e)
                        if crate::error::vanished(&e)
                            || repo.settings.is_unit_manifest(&f.path) =>
                    {
                        return Ok((Vec::new(), None));
                    }
                    r => r.with_context(|| format!("read reference source {}", f.path))?,
                };
                if bytes.len() as u64 > LIMIT {
                    return Ok((Vec::new(), Some(Skipped(TooLarge))));
                }
                Ok((
                    extract(
                        repo,
                        &f.path,
                        &String::from_utf8_lossy(&bytes),
                        builtin,
                        &roots,
                    ),
                    Some(Analysed),
                ))
            })
            .collect();
        let batches = batches?;
        let mut all = Vec::with_capacity(batches.iter().map(|(refs, _)| refs.len()).sum());
        let mut by_target: BTreeMap<Arc<str>, TargetRefs> = BTreeMap::new();
        let mut counts = BTreeMap::new();
        for (f, (batch, scan)) in repo.files.iter().zip(batches) {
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
            if batch.is_empty() {
                continue;
            }
            let temporary = repo.settings.noisy_path(&f.path, false)
                || repo
                    .zone(f.zone)
                    .is_some_and(|(_, z)| z.role == ZoneRole::Ephemeral);
            for r in batch {
                if let Some(target) = &r.target {
                    let refs = by_target.entry(target.clone()).or_default();
                    refs.rows.push(all.len());
                    refs.ephemeral += usize::from(temporary);
                }
                all.push(r);
            }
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
        Ok(Self {
            all,
            by_target,
            scope: Arc::new(scope),
        })
    }

    pub(crate) fn used(&self, path: &str) -> bool {
        self.by_target
            .get(path)
            .is_some_and(|r| r.rows.len() > r.ephemeral)
    }

    pub fn usage(&self, path: &str) -> Usage {
        let exact = self.by_target.get(path);
        let via_dir = parents(path)
            .filter(|p| !p.is_empty())
            .filter_map(|p| self.by_target.get(p))
            .map(|r| r.rows.len())
            .sum();
        let n = exact.map_or(0, |r| r.rows.len());
        let ephemeral_refs = exact.map_or(0, |r| r.ephemeral);
        Usage {
            used: n > ephemeral_refs,
            via_dir,
            ephemeral_refs,
            inbound: n + via_dir,
        }
    }

    pub fn query<'a>(&'a self, repo: &Repo, path: &'a str) -> RefsResponse<'a> {
        let ty = existing(repo, path).map_or(TargetType::Missing, |(_, ty)| ty);
        let mut inbound = Vec::new();
        let mut add = |refs: &TargetRefs, how| {
            inbound.extend(refs.rows.iter().map(|&i| RefHit {
                reference: &self.all[i],
                how,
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
        // Formal sources first so temporary files do not bury them.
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
