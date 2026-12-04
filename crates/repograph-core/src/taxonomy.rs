use crate::{api::*, index::Index, scan::FileEntry};
use serde::Serialize;
use std::collections::{BTreeSet, HashMap, HashSet};

impl Index {
    pub(crate) fn rule(&self, f: &FileEntry) -> Option<&str> {
        f.rule.map(|i| {
            self.repo.settings.config.taxonomy.rules[i]
                .category
                .as_str()
        })
    }
    pub(crate) fn classification<'a>(
        &'a self,
        c: &'a CatalogFile,
        f: &FileEntry,
        scope: Scope,
        set: Option<&'a AssetSet>,
    ) -> Classification<'a> {
        let (stored, source, suggestion) = match scope {
            Scope::Assets => c.assets.get(f.path.as_ref()).map(|m| {
                (
                    m.category.as_deref(),
                    m.category_source,
                    m.suggestion.as_ref(),
                )
            }),
            Scope::Docs => c.docs.get(f.path.as_ref()).map(|m| {
                (
                    m.category.as_deref(),
                    m.category_source,
                    m.suggestion.as_ref(),
                )
            }),
        }
        .unwrap_or_default();
        let accepted = stored
            .zip(source)
            .map(|(id, src)| (id, src.as_str()))
            .or_else(|| crate::sets::inherited(set).map(|id| (id, "set")));
        let (category, category_source, category_unknown) = match accepted {
            Some((id, src)) => (
                Some(id),
                Some(src),
                !self.repo.settings.config.taxonomy.known(scope, id),
            ),
            None => {
                let rule = self.rule(f);
                (rule, rule.map(|_| "rule"), false)
            }
        };
        Classification {
            category,
            category_source,
            category_unknown,
            suggestion,
            unit: self.units.owner(f),
        }
    }
    pub fn taxonomy<'a>(&'a self, c: &'a CatalogFile) -> Taxonomy<'a> {
        let settings = &self.repo.settings;
        let cfg = &settings.config.taxonomy;
        let mut counts = Counts::default();
        let mut assets = HashMap::new();
        let mut docs = HashMap::new();
        let owners = crate::sets::ownership(c);
        let mut counted = HashSet::new();
        let mut queued_sets = HashSet::new();
        for f in &self.repo.files {
            let (scope, coverage, nodes) = match Scope::of(f.kind) {
                Some(Scope::Assets) if !f.noise => (Scope::Assets, &mut counts.assets, &mut assets),
                Some(Scope::Docs) if self.docs.get(&f.path).is_some() => {
                    (Scope::Docs, &mut counts.docs, &mut docs)
                }
                _ => continue,
            };
            let set = owners.get(f.path.as_ref()).copied();
            let entry = self.classification(c, f, scope, set);
            coverage.total += 1;
            match entry.category_source {
                Some("human") => coverage.human += 1,
                Some("agent") => coverage.agent += 1,
                Some("set") => coverage.set += 1,
                Some("rule") => coverage.rule += 1,
                _ => coverage.none += 1,
            }
            let nearest = |id: &'a str| {
                std::iter::once(id)
                    .chain(crate::paths::parents(id))
                    .take_while(|p| !p.is_empty())
                    .find(|p| cfg.known(scope, p))
            };
            if let Some(id) = entry.category.and_then(|id| {
                if entry.category_unknown {
                    nearest(id)
                } else {
                    Some(id)
                }
            }) {
                nodes.entry(id).or_insert((0, 0)).0 += 1;
            }
            if let Some(s) = entry.suggestion {
                coverage.suggested += 1;
                coverage.needs_vision += usize::from(s.needs_vision);
            }
            let mut targets = crate::sets::pending_targets(set, entry.suggestion).peekable();
            if targets.peek().is_some()
                && set.is_none_or(|s| queued_sets.insert(s.info.id.as_str()))
            {
                coverage.suggested_sets += 1;
            }
            for target in targets.flatten() {
                for node in std::iter::once(target)
                    .chain(crate::paths::parents(target))
                    .take_while(|p| !p.is_empty())
                {
                    if set.is_none_or(|s| counted.insert((s.info.id.as_str(), node))) {
                        nodes.entry(node).or_insert((0, 0)).1 += 1;
                    }
                }
            }
        }
        Taxonomy {
            assets: tree(&cfg.assets, assets, cfg.max_leaf),
            docs: tree(&cfg.docs, docs, cfg.max_leaf),
            tags: tag_counts(&self.repo, c),
            guide: settings.guide.is_some(),
            max_leaf: cfg.max_leaf,
            counts,
        }
    }
}
pub(crate) fn tag_counts<'a>(repo: &'a crate::scan::Repo, c: &CatalogFile) -> Vec<TagCount<'a>> {
    let mut tags: Vec<_> = repo
        .settings
        .config
        .taxonomy
        .tags
        .iter()
        .map(|tag| TagCount { tag, count: 0 })
        .collect();
    if tags.is_empty() {
        return tags;
    }
    for (p, m) in &c.assets {
        if !m.tags.is_empty() && repo.file(p).is_some_and(|f| f.kind.media() && !f.noise) {
            for t in &mut tags {
                t.count += usize::from(m.tags.contains(&t.tag.id));
            }
        }
    }
    tags
}
fn tree<'a>(
    nodes: &'a [Node],
    direct: HashMap<&str, (usize, usize)>,
    limit: Option<usize>,
) -> Vec<TaxNode<'a>> {
    let mut descendants: HashMap<&str, Vec<TaxNode<'a>>> = HashMap::new();
    for n in nodes.iter().rev() {
        let mut children = descendants.remove(n.id.as_str()).unwrap_or_default();
        children.reverse();
        let (direct_count, suggested) = direct.get(n.id.as_str()).copied().unwrap_or_default();
        let count = direct_count + children.iter().map(|child| child.count).sum::<usize>();
        let oversized = children.is_empty() && limit.is_some_and(|max| count > max);
        let p = crate::paths::parent(&n.id);
        descendants.entry(p).or_default().push(TaxNode {
            node: n,
            children,
            count,
            suggested,
            oversized,
        });
    }
    let mut roots = descendants.remove("").unwrap_or_default();
    roots.reverse();
    roots
}
#[derive(Serialize)]
pub struct Status<'a> {
    #[serde(flatten)]
    pub counts: Counts,
    pub oversized: BTreeSet<&'a str>,
}
impl<'a> Taxonomy<'a> {
    pub fn status(self) -> Status<'a> {
        fn add<'a>(nodes: &[TaxNode<'a>], out: &mut BTreeSet<&'a str>) {
            for n in nodes {
                if n.oversized {
                    out.insert(&n.node.id);
                } else {
                    add(&n.children, out);
                }
            }
        }
        let mut oversized = BTreeSet::new();
        add(&self.assets, &mut oversized);
        add(&self.docs, &mut oversized);
        Status {
            counts: self.counts,
            oversized,
        }
    }
}
