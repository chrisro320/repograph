use crate::{api::*, index::Index, overview::CoverCandidate, scan::FileEntry};
use serde::Serialize;
use std::collections::{BTreeSet, HashMap, HashSet};

impl Index {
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
                let rule = self.rule(f).filter(|_| f.scope == Some(scope));
                (rule, rule.map(|_| "rule"), false)
            }
        };
        Classification {
            category,
            category_source,
            category_unknown,
            suggestion: self.repo.pending_suggestion(f, suggestion),
            unit: self.units.owner(f),
        }
    }
    pub fn judge_population<'a>(&'a self, c: &'a CatalogFile) -> impl Iterator<Item = (&'a FileEntry, Scope, Classification<'a>)> {
        let owners = crate::sets::ownership(c);
        self.repo.files.iter().filter_map(move |f| {
            let scope = self.indexed_scope(f, Scope::of(f.kind))?;
            if f.private_key || f.is_linked() { return None; }
            let set = owners.get(f.path.as_ref()).copied().filter(|_| scope == Scope::Assets);
            Some((f, scope, self.classification(c, f, scope, set)))
        })
    }
    pub fn taxonomy<'a>(&'a self, c: &'a CatalogFile) -> Taxonomy<'a> {
        self.taxonomy_for(c, |f| Scope::of(f.kind), true)
    }
    pub fn ticket_status<'a>(&'a self, c: &'a CatalogFile) -> Status<'a> {
        self.taxonomy_for(c, |f| f.scope, false).status()
    }
    fn taxonomy_for<'a>(
        &'a self,
        c: &'a CatalogFile,
        scope_for: impl Fn(&FileEntry) -> Option<Scope>,
        include_previews: bool,
    ) -> Taxonomy<'a> {
        let settings = &self.repo.settings;
        let cfg = &settings.config.taxonomy;
        let mut counts = Counts::default();
        let mut unjudged_previews = UnjudgedPreviews::default();
        let mut assets: HashMap<&str, NodeStats<'_>> = HashMap::new();
        let mut docs: HashMap<&str, NodeStats<'_>> = HashMap::new();
        let owners = crate::sets::ownership(c);
        let mut queued_sets = HashSet::new();
        for f in &self.repo.files {
            let (scope, coverage, nodes) = match self.indexed_scope(f, scope_for(f)) {
                Some(Scope::Assets) => (Scope::Assets, &mut counts.assets, &mut assets),
                Some(Scope::Docs) => (Scope::Docs, &mut counts.docs, &mut docs),
                _ => continue,
            };
            let set = if scope == Scope::Assets { owners.get(f.path.as_ref()).copied() } else { None };
            let entry = self.classification(c, f, scope, set);
            coverage.total += 1;
            if entry.category.is_none() && !f.private_key {
                coverage.unjudged += usize::from(entry.suggestion.is_none());
                coverage.disputed += usize::from(entry.suggestion.is_some_and(|s| s.disputed(c.opinion(scope, &f.path, s, ||self.repo.hash(f)))));
                if include_previews && entry.suggestion.is_none() {
                    match scope {
                        Scope::Assets => {
                            let count = unjudged_previews.asset_counts.entry(f.kind.as_str()).or_default();
                            *count += 1;
                            if *count <= UNJUDGED_PREVIEW_LIMIT {
                                unjudged_previews.assets.push(UnjudgedAssetPreview {
                                    path: &f.path,
                                    kind: f.kind,
                                    mtime: timestamp(f.mtime),
                                });
                            }
                        }
                        Scope::Docs if unjudged_previews.docs.len() < UNJUDGED_PREVIEW_LIMIT => {
                            if let Some(doc) = self.docs.get(&f.path) {
                                unjudged_previews.docs.push(UnjudgedDocPreview {
                                    path: &f.path,
                                    title: &doc.title,
                                    excerpt: &doc.excerpt,
                                });
                            }
                        }
                        _ => {}
                    }
                }
            }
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
                let stat = nodes.entry(id).or_default();
                stat.count += 1;
                if scope == Scope::Assets && CoverCandidate::is_raster(f) {
                    let status = c
                        .assets
                        .get(f.path.as_ref())
                        .map_or("unreviewed", |a| {
                            a.effective_status(|| self.repo.hash(f)).as_str()
                        });
                    let set_cover = set.is_some_and(|s| {
                        s.info.state == SetState::Confirmed
                            && s.cover.as_deref() == Some(f.path.as_ref())
                    });
                    let candidate = CoverCandidate::new(f, status, set_cover, &self.repo.settings.config.covers);
                    CoverCandidate::consider(&mut stat.cover, candidate);
                    let confirmed_set = set
                        .filter(|s| s.info.state == SetState::Confirmed)
                        .map(|s| s.info.id.as_str());
                    stat.previews.push(confirmed_set, candidate);
                }
            }
            if let Some(s) = entry.suggestion {
                coverage.suggested += 1;
                coverage.needs_vision += usize::from(s.needs_vision);
            }
            let Some(target) = crate::sets::pending_target(set, entry.suggestion) else {
                continue;
            };
            if set.is_some_and(|s| !queued_sets.insert(s.info.id.as_str())) {
                continue;
            }
            coverage.suggested_sets += 1;
            if let Some(target) = target {
                for node in std::iter::once(target)
                    .chain(crate::paths::parents(target))
                    .take_while(|p| !p.is_empty())
                {
                    nodes.entry(node).or_default().suggested += 1;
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
            unjudged_previews,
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

const CATEGORY_PREVIEW_LIMIT: usize = 4;
const UNJUDGED_PREVIEW_LIMIT: usize = 4;

#[derive(Default)]
struct PreviewPool<'a> {
    distinct: Vec<(Option<&'a str>, CoverCandidate<'a>)>,
    extras: Vec<CoverCandidate<'a>>,
}

impl<'a> PreviewPool<'a> {
    fn push(&mut self, set_id: Option<&'a str>, candidate: Option<CoverCandidate<'a>>) {
        let Some(candidate) = candidate else {
            return;
        };
        if let Some(sid) = set_id
            && let Some(pos) = self.distinct.iter().position(|(existing, _)| *existing == Some(sid))
        {
            let (_, existing) = self.distinct[pos];
            if candidate.key() > existing.key() {
                self.distinct.remove(pos);
                let at = self
                    .distinct
                    .partition_point(|(_, other)| other.key() > candidate.key());
                self.distinct.insert(at, (Some(sid), candidate));
                CoverCandidate::push_top(&mut self.extras, Some(existing), CATEGORY_PREVIEW_LIMIT);
            } else {
                CoverCandidate::push_top(&mut self.extras, Some(candidate), CATEGORY_PREVIEW_LIMIT);
            }
            return;
        }
        let at = self
            .distinct
            .partition_point(|(_, other)| other.key() > candidate.key());
        if at < CATEGORY_PREVIEW_LIMIT {
            if self.distinct.len() == CATEGORY_PREVIEW_LIMIT {
                self.distinct.pop();
            }
            self.distinct.insert(at, (set_id, candidate));
        }
    }

    fn into_previews(self) -> Vec<CoverPreview<'a>> {
        let mut out: Vec<CoverPreview<'a>> = self
            .distinct
            .into_iter()
            .map(|(_, cand)| cand.preview())
            .collect();
        for cand in self.extras {
            if out.len() >= CATEGORY_PREVIEW_LIMIT {
                break;
            }
            out.push(cand.preview());
        }
        out
    }
}

#[derive(Default)]
struct NodeStats<'a> {
    count: usize,
    suggested: usize,
    cover: Option<CoverCandidate<'a>>,
    previews: PreviewPool<'a>,
}

fn tree<'a>(
    nodes: &'a [Node],
    mut direct: HashMap<&'a str, NodeStats<'a>>,
    limit: Option<usize>,
) -> Vec<TaxNode<'a>> {
    let mut descendants: HashMap<&str, Vec<TaxNode<'a>>> = HashMap::new();
    for n in nodes.iter().rev() {
        let mut children = descendants.remove(n.id.as_str()).unwrap_or_default();
        children.reverse();
        let stat = direct.remove(n.id.as_str()).unwrap_or_default();
        let count = stat.count + children.iter().map(|child| child.count).sum::<usize>();
        let oversized = children.is_empty() && limit.is_some_and(|max| count > max);
        let p = crate::paths::parent(&n.id);
        if !p.is_empty() && stat.cover.is_some() {
            CoverCandidate::consider(&mut direct.entry(p).or_default().cover, stat.cover);
        }
        descendants.entry(p).or_default().push(TaxNode {
            node: n,
            children,
            count,
            suggested: stat.suggested,
            oversized,
            cover: stat.cover.map(CoverCandidate::preview),
            previews: stat.previews.into_previews(),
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
