use super::{
    extract::extract,
    resolve::{Roots, existing},
};
use crate::{api::*, kinds::extension, paths::parents, scan::Repo};
use anyhow::{Context, Result};
use rayon::prelude::*;
use std::{collections::BTreeMap, sync::Arc};
const LIMIT: u64 = 2 * 1024 * 1024;
#[derive(Default)]
struct TargetRefs {
    rows: Vec<usize>,
    ephemeral: usize,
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
        let roots = Roots::new(repo);
        let batches: Result<Vec<Vec<Ref>>> = repo
            .files
            .par_iter()
            .map(|f| {
                let ext = extension(&f.path);
                let rules = &repo.settings.config.references;
                let builtin = rules.extensions.iter().any(|e| e.eq_ignore_ascii_case(ext));
                if repo.settings.is_metadata(&f.path)
                    || f.size > LIMIT
                    || !builtin && !rules.patterns.iter().any(|p| p.scans(ext, false))
                {
                    return Ok(Vec::new());
                }
                if let Some(md) = cached(&f.path) {
                    return Ok(if md.len() <= LIMIT as usize {
                        extract(repo, &f.path, md, builtin, &roots)
                    } else {
                        Vec::new()
                    });
                }
                let bytes = match repo.read_limited(f, LIMIT + 1) {
                    Err(e)
                        if crate::error::vanished(&e)
                            || repo.settings.is_unit_manifest(&f.path) =>
                    {
                        return Ok(Vec::new());
                    }
                    r => r.with_context(|| format!("read reference source {}", f.path))?,
                };
                if bytes.len() as u64 > LIMIT {
                    return Ok(Vec::new());
                }
                Ok(extract(
                    repo,
                    &f.path,
                    &String::from_utf8_lossy(&bytes),
                    builtin,
                    &roots,
                ))
            })
            .collect();
        let batches = batches?;
        let mut all = Vec::with_capacity(batches.iter().map(Vec::len).sum());
        let mut by_target: BTreeMap<Arc<str>, TargetRefs> = BTreeMap::new();
        for (f, batch) in repo.files.iter().zip(batches) {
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
        Ok(Self { all, by_target })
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
