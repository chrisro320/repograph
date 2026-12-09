mod coverage;
mod derive;
mod impact;
mod layout;
mod rows;
mod rules;
#[cfg(test)]
mod tests;
mod types;
use crate::{
    api::{FileKind, TargetType},
    error::missing,
    kinds::extension,
    refs::index::RefIndex,
    scan::Repo,
};
use derive::{Bucket, Derivation, Owners, under};
use std::collections::{BTreeMap, HashSet};
use std::sync::Arc;
pub use types::*;

fn scope_parts(
    d: &Derivation,
    top: &[Bucket],
    index: &RefIndex,
    id: &str,
) -> Option<(usize, Bucket, Vec<Bucket>)> {
    let synthetic = id.strip_prefix("loose:").or_else(|| id.strip_prefix("rest:"));
    let (hint, group) = synthetic
        .and_then(|s| s.rsplit_once("@group:"))
        .map_or((synthetic.unwrap_or(id), None), |(p, g)| (p, Some(g)));
    let mut todo: Vec<_> = top.iter().enumerate().map(|(n, b)| (n, b.clone())).collect();
    let mut visited = HashSet::new();
    while let Some((n, b)) = todo.pop() {
        if !visited.insert(b.id.clone()) {
            continue;
        }
        if b.id == id {
            let inside = d.inside(&b, index);
            return Some((n, b, inside));
        }
        if b.kind != ModuleKind::Loose
            && (group.is_some_and(|g| b.id.strip_prefix("group:") == Some(g))
                || !b.folded.is_empty() && (id.starts_with("group:") || group.is_some())
                || b.paths.iter().any(|p| under(hint, p) || under(p, hint)))
        {
            todo.extend(d.inside(&b, index).into_iter().filter(|p| p.id != b.id).map(|p| (n, p)));
        }
    }
    None
}

pub struct Partition {
    derivation: Derivation,
    refs: Arc<RefIndex>,
    top: Vec<Bucket>,
    owners: Owners,
}

impl Partition {
    pub fn new(repo: Arc<Repo>, refs: Arc<RefIndex>) -> Self {
        let mut derivation = Derivation::new(repo.clone(), rows::rows(&repo, &refs));
        let top = derivation.top(&refs);
        let owners = Owners::new(&repo, &top);
        Self { derivation, refs, top, owners }
    }
    pub fn modules(&self, scope: Option<&str>, docs: bool) -> anyhow::Result<ModuleGraph> {
        self.build(scope, docs, 500)
    }
    pub fn modules_for_check(&self, scope: Option<&str>, docs: bool) -> anyhow::Result<ModuleGraph> {
        self.build(scope, docs, usize::MAX)
    }
    fn build(&self, scope: Option<&str>, docs: bool, limit: usize) -> anyhow::Result<ModuleGraph> {
        let repo = &self.derivation.repo;
        let top = &self.top;
        let top_owner = &self.owners;
        let scoped = scope
            .map(|id| {
                scope_parts(&self.derivation, top, &self.refs, id).ok_or_else(|| missing("找不到這個模組。"))
            })
            .transpose()?;
        let mut inside_len = 0;
        let scoped_buckets = if let Some((idx, scope, mut inside)) = scoped {
            inside_len = inside.len();
            for (n, mut b) in top.iter().cloned().enumerate() {
                if n == idx {
                    b.members.retain(|i| scope.members.binary_search(i).is_err());
                }
                if !b.members.is_empty() {
                    inside.push(b);
                }
            }
            Some(inside)
        } else {
            None
        };
        let buckets = scoped_buckets.as_deref().unwrap_or(top);
        let is_context = |n| scope.is_some() && n >= inside_len;
        let scoped_owner = scope.map(|_| Owners::new(repo, buckets));
        let owner = scoped_owner.as_ref().unwrap_or(top_owner);
        let rules = &repo.settings.config.modules.rules;
        let mut violations = Violations::default();
        let mut edges: BTreeMap<(usize, usize), (ModuleEdge, usize)> = BTreeMap::new();
        let mut context = HashSet::new();
        for row in rows::rows(repo, &self.refs) {
            let src = &row.source.path;
            let a = owner.get(src);
            let b = owner.get(row.target);
            let mut edge = a
                .zip(b)
                .filter(|&(a, b)| {
                    a != b && !(is_context(a) && is_context(b)) && (docs || row.source.kind != FileKind::Doc)
                })
                .map(|(a, b)| {
                    context.insert(a);
                    context.insert(b);
                    let (e, last) = edges.entry((a, b)).or_insert_with(|| {
                        (
                            ModuleEdge {
                                from: buckets[a].id.clone(),
                                to: buckets[b].id.clone(),
                                refs: 0,
                                files: 0,
                                cycle: false,
                                rule: None,
                                violations: 0,
                            },
                            usize::MAX,
                        )
                    });
                    e.refs += 1;
                    if *last != row.source.ordinal {
                        e.files += 1;
                        *last = row.source.ordinal;
                    }
                    e
                });
            if !rules.is_empty() {
                let dest = top_owner.get(row.target);
                if row.r.target_type == TargetType::Dir && dest.is_none() {
                    continue;
                }
                for rule in rules.iter().filter(|r| rules::broken(r, row)) {
                    violations.add(
                        rule,
                        row,
                        top_owner.get(src).map_or("", |n| &top[n].id),
                        dest.map_or("", |n| &top[n].id),
                        limit,
                    );
                    if let Some(e) = edge.as_deref_mut() {
                        e.violations += 1;
                        if e.rule.is_none() {
                            e.rule = Some(rule.id.clone());
                        }
                    }
                }
            }
        }
        let mut code_extensions = BTreeMap::new();
        let mut coverage = ModuleCoverage::default();
        let mut nodes: Vec<_> = buckets
            .iter()
            .enumerate()
            .filter(|(n, _)| !is_context(*n) || context.contains(n))
            .map(|(n, b)| {
                if !is_context(n) {
                    for f in b.members.iter().map(|&i| &repo.files[i]).filter(|f| f.kind == FileKind::Code) {
                        let ext = extension(&f.path);
                        if let Some(count) = code_extensions.get_mut(ext) {
                            *count += 1;
                        } else {
                            *code_extensions.entry(ext.to_ascii_lowercase()).or_default() += 1;
                        }
                        coverage.code_files += 1;
                    }
                }
                b.node(repo, is_context(n))
            })
            .collect();
        nodes.sort_by(|a, b| a.id.cmp(&b.id));
        let mut edges: Vec<_> = edges.into_values().map(|(e, _)| e).collect();
        edges.sort_by(|a, b| (&a.from, &a.to).cmp(&(&b.from, &b.to)));
        let cycles = layout::arrange(&mut nodes, &mut edges);
        Ok(ModuleGraph {
            scope: scope.map(str::to_owned),
            docs,
            nodes,
            edges,
            cycles,
            rules: rules.clone(),
            violations,
            coverage,
            code_extensions,
        })
    }
}
