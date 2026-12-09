use crate::{
    api::*,
    error::{invalid, missing},
    index::Index,
    kinds::extension,
    paths::name,
    scan::FileEntry,
};
use anyhow::Result;

#[derive(Clone, Copy)]
pub enum OrphanClass {
    Silent,
    Indirect,
}

#[derive(Clone, Copy)]
pub struct AssetQuery<'a> {
    pub kind: Option<&'a str>,
    pub zone: Option<&'a str>,
    pub status: Option<&'a str>,
    pub category: Option<&'a str>,
    pub suggested: bool,
    pub collapse: bool,
    pub suggestion: Option<&'a str>,
    pub tag: Option<&'a str>,
    pub reference: Option<&'a str>,
    pub cleanup: Option<&'a str>,
    pub text: Option<&'a str>,
    pub sort: Option<&'a str>,
    pub include_noise: bool,
    pub orphan_class: Option<OrphanClass>,
    pub layout: bool,
    pub path_at: Option<&'a str>,
    pub set_at: Option<&'a str>,
    pub offset: usize,
    pub limit: usize,
}
impl Default for AssetQuery<'_> {
    fn default() -> Self {
        Self {
            kind: None,
            zone: None,
            status: None,
            category: None,
            suggested: false,
            collapse: false,
            suggestion: None,
            tag: None,
            reference: None,
            cleanup: None,
            text: None,
            sort: None,
            include_noise: true,
            orphan_class: None,
            layout: false,
            path_at: None,
            set_at: None,
            offset: 0,
            limit: 120,
        }
    }
}
fn matches(csv: Option<&str>, value: Option<&str>) -> bool {
    csv.is_none_or(|csv| value.is_some_and(|v| csv.split(',').any(|s| s == v)))
}
fn category_matches(filter: &str, category: Option<&str>) -> bool {
    match category {
        None => filter == "_none",
        Some(id) => filter != "_none" && crate::paths::below(id, filter),
    }
}
struct Row<'a> {
    file: &'a FileEntry,
    meta: Option<&'a AssetMeta>,
    classification: Classification<'a>,
    zone: Option<&'a str>,
    status: &'static str,
    used: bool,
    indirect: bool,
    inbound: usize,
    group: Option<&'a DuplicateGroup>,
    set: Option<&'a AssetSet>,
}
impl<'a> Row<'a> {
    fn new(
        i: &'a Index,
        h: &'a crate::hygiene::HygieneView,
        c: &'a CatalogFile,
        f: &'a FileEntry,
        set: Option<&'a AssetSet>,
    ) -> Self {
        let meta = c.assets.get(f.path.as_ref());
        let use_ = i.refs.usage(&f.path);
        let group = h.duplicate(&f.path);
        Self {
            file: f,
            meta,
            set,
            classification: i.classification(c, f, Scope::Assets, set),
            zone: i.repo.zone(f.zone).map(|(id, _)| id),
            status: meta.map_or("unreviewed", |m| {
                m.effective_status(|| i.repo.hash(f)).as_str()
            }),
            used: use_.used,
            indirect: use_.via_dir != 0 || use_.ephemeral_refs != 0,
            inbound: use_.inbound,
            group,
        }
    }
    fn matches_orphan(&self, class: OrphanClass) -> bool {
        !self.used && self.indirect == matches!(class, OrphanClass::Indirect)
    }

    fn second_opinion(&self, i: &Index) -> Option<&'a SecondOpinion> {
        let meta = self.meta?;
        let second = meta.second_opinion.as_ref()?;
        second.matches(meta.suggestion.as_ref(), i.repo.hash(self.file)).then_some(second)
    }
    fn item(&self, i: &Index, set: Option<SetRef<'a>>) -> AssetItem<'a> {
        let f = self.file;
        AssetItem {
            path: &f.path,
            name: name(&f.path),
            kind: f.kind,
            ext: extension(&f.path).to_ascii_lowercase(),
            size: f.size,
            mtime: timestamp(f.mtime),
            zone: self.zone,
            width: f.width,
            height: f.height,
            status: self.status,
            content_changed: self.meta.is_some_and(|m| m.status.as_str() != self.status),
            disagreement: self.classification.suggestion.is_some_and(|s|
                self.second_opinion(i).is_some_and(|o| s.category != o.category)),
            classification: self.classification,
            fields: self.meta.map_or_else(
                || {
                    static EMPTY: Fields = Fields::new();
                    &EMPTY
                },
                |m| &m.fields,
            ),
            tags: self.meta.map_or(&[], |m| &m.tags),
            cleanup: self.meta.and_then(|m| m.cleanup),
            inbound: self.inbound,
            dup_group: self.group.map(|g| g.hash.as_str()),
            protect: crate::cleanup::reasons(&i.repo, &i.refs, f, self.meta, None, || i.repo.hash(f)),
            has_provenance: self.meta.is_some_and(|m| m.provenance.is_some()),
            set,
        }
    }
}
fn matching_row<'a>(
    i: &'a Index,
    h: &'a crate::hygiene::HygieneView,
    c: &'a CatalogFile,
    f: &'a FileEntry,
    set: Option<&'a AssetSet>,
    q: &AssetQuery<'_>,
    needle: Option<&str>,
) -> Option<Row<'a>> {
    if !f.kind.media()
        || f.noise && (!q.include_noise || q.suggestion.is_some())
        || !matches(q.kind, Some(f.kind.as_str()))
    {
        return None;
    }
    let r = Row::new(i, h, c, f, set);
    if !matches(q.zone, Some(r.zone.unwrap_or("_unzoned")))
        || !matches(q.status, Some(r.status))
        || q.status.is_some() && r.status == "planned"
        || (q.suggested || q.suggestion.is_some())
            && !crate::sets::pending_target(
                set.filter(|_| q.collapse),
                r.classification.suggestion,
            )
            .is_some_and(|target| q.suggestion.is_none_or(|id| category_matches(id, target)))
        || q.tag.is_some_and(|csv| {
            !csv.split(',')
                .all(|id| r.meta.is_some_and(|m| m.tags.iter().any(|t| t == id)))
        })
        || q.category.is_some_and(|csv| {
            !csv.split(',')
                .any(|s| category_matches(s, r.classification.category))
        })
        || q.reference.is_some_and(|s| {
            !s.split(',').any(|p| match p {
                "referenced" => r.used,
                "orphan" => !r.used,
                "duplicate" => r.group.is_some(),
                _ => false,
            })
        })
        || q.cleanup.is_some_and(|s| {
            !s.split(',').any(|p| {
                r.meta
                    .and_then(|m| m.cleanup)
                    .is_some_and(|c| p == "any" || p == c.as_str())
            })
        })
    {
        return None;
    }
    if let Some(n) = needle {
        let contains = |s: &str| s.to_lowercase().contains(n);
        if !(contains(&f.path)
            || r.classification.category.is_some_and(contains)
            || q.collapse && set.is_some_and(|s| contains(&s.info.title))
            || r.meta.is_some_and(|m| {
                contains(&m.review_note) || m.tags.iter().any(|t| contains(t))
            }))
        {
            return None;
        }
    }
    Some(r)
}

pub fn page<'a>(
    i: &'a Index,
    h: &'a crate::hygiene::HygieneView,
    c: &'a CatalogFile,
    q: &AssetQuery<'_>,
) -> Result<AssetPage<'a>> {
    let sort = q.sort.unwrap_or("path");
    let desc = sort.starts_with('-');
    let key = sort.strip_prefix('-').unwrap_or(sort);
    if !matches!(key, "path" | "size" | "mtime" | "inbound") {
        return Err(invalid("invalid asset sort"));
    }
    let needle = q.text.filter(|s| !s.is_empty()).map(str::to_lowercase);
    let filtered = q.kind.is_some()
        || q.zone.is_some()
        || q.status.is_some()
        || q.category.is_some()
        || q.suggested
        || q.suggestion.is_some()
        || q.tag.is_some()
        || q.reference.is_some()
        || q.cleanup.is_some()
        || needle.is_some()
        || !q.include_noise
        || q.orphan_class.is_some();
    let mut rows = Vec::new();
    let mut seen_sets = std::collections::HashSet::new();
    let mut matching_members = std::collections::HashMap::<&str, std::collections::HashSet<&str>>::new();
    let owners = crate::sets::ownership(c);
    for f in &i.repo.files {
        let set = owners.get(f.path.as_ref()).copied();
        if q.collapse && !filtered && set.is_some_and(|s| seen_sets.contains(s.info.id.as_str())) {
            continue;
        }
        let Some(r) = matching_row(i, h, c, f, set, q, needle.as_deref()) else {
            continue;
        };
        if q.orphan_class.is_some_and(|class| !r.matches_orphan(class)) {
            continue;
        }
        if q.collapse && let Some(s) = set {
            if filtered {
                matching_members.entry(s.info.id.as_str()).or_default().insert(f.path.as_ref());
            }
            if !seen_sets.insert(s.info.id.as_str()) {
                continue;
            }
        }
        rows.push(r);
    }
    let mut views = std::collections::HashMap::new();
    if q.collapse {
        for r in &mut rows {
            if let Some(s) = r.set {
                let view = if filtered {
                    crate::sets::Presentation::matching(
                        &i.repo,
                        s,
                        matching_members.get(s.info.id.as_str()).expect("matching set members"),
                    )
                } else {
                    crate::sets::Presentation::new(&i.repo, s)
                };
                if view.cover != r.file.path.as_ref() {
                    *r = Row::new(
                        i,
                        h,
                        c,
                        i.repo.file(view.cover).expect("indexed set cover"),
                        Some(s),
                    );
                }
                views.insert(s.info.id.as_str(), view);
            }
        }
    }
    if key == "path" {
        if q.collapse && !views.is_empty() {
            rows.sort_unstable_by(|a, b| a.file.path.cmp(&b.file.path));
        }
        if desc {
            rows.reverse();
        }
    } else {
        rows.sort_unstable_by(|a, b| {
            let ord = match key {
                "size" => a.file.size.cmp(&b.file.size),
                "mtime" => a.file.mtime.cmp(&b.file.mtime),
                _ => a.inbound.cmp(&b.inbound),
            };
            let ord = if desc { ord.reverse() } else { ord };
            ord.then_with(|| a.file.path.cmp(&b.file.path))
        });
    }
    let total = rows.len();
    let position = q.set_at.map_or_else(
        || {
            q.path_at
                .and_then(|path| rows.iter().position(|r| r.file.path.as_ref() == path))
        },
        |id| {
            rows.iter()
                .position(|r| r.set.is_some_and(|s| s.info.id == id))
        },
    );
    let next_set = position
        .filter(|_| q.set_at.is_some() && q.collapse)
        .and_then(|at| {
            rows[at + 1..]
                .iter()
                .position(|r| r.set.is_some())
                .map(|next| at + 1 + next)
        });
    let layout = q.layout.then(|| {
        rows.iter()
            .map(|r| match (r.file.width, r.file.height) {
                (Some(w), Some(h)) if w != 0 && h != 0 => {
                    (h as f64 / w as f64 * 1000.0).round().max(1.0) as u32
                }
                _ => 0,
            })
            .collect()
    });
    let layout_width = q.layout.then(|| {
        rows.iter()
            .map(|r| match (r.file.width, r.file.height) {
                (Some(w), Some(h)) if w != 0 && h != 0 => u32::try_from(w).unwrap_or(u32::MAX),
                _ => 0,
            })
            .collect()
    });
    Ok(AssetPage {
        total,
        offset: q.offset,
        layout,
        layout_width,
        position,
        next_set,
        items: rows
            .into_iter()
            .skip(q.offset)
            .take(q.limit.min(500))
            .map(|r| {
                let reference = r.set.map(|s| {
                    views
                        .entry(s.info.id.as_str())
                        .or_insert_with(|| crate::sets::Presentation::new(&i.repo, s))
                        .reference(r.file)
                });
                r.item(i, reference)
            })
            .collect(),
    })
}
pub(crate) fn item<'a>(
    i: &'a Index,
    h: &'a crate::hygiene::HygieneView,
    c: &'a CatalogFile,
    f: &'a FileEntry,
    set: Option<&'a AssetSet>,
    reference: Option<SetRef<'a>>,
) -> AssetItem<'a> {
    Row::new(i, h, c, f, set).item(i, reference)
}
pub fn detail<'a>(
    i: &'a Index,
    h: &'a crate::hygiene::HygieneView,
    c: &'a CatalogFile,
    path: &'a str,
    last: Option<CommitBrief>,
) -> Result<AssetDetail<'a>> {
    let f = i
        .repo
        .file(path)
        .filter(|f| f.kind.media())
        .ok_or_else(|| missing(path))?;
    let set = c
        .sets
        .values()
        .find(|s| s.members.iter().any(|p| p == path));
    let reference = set.map(|s| crate::sets::Presentation::new(&i.repo, s).reference(f));
    let r = Row::new(i, h, c, f, set);
    let duplicates = r
        .group
        .into_iter()
        .flat_map(|g| &g.paths)
        .filter(|p| p.as_ref() != path)
        .map(AsRef::as_ref)
        .collect();
    Ok(AssetDetail {
        item: r.item(i, reference),
        meta: r.meta.map(|m| {
            let mut visible = m.visible(r.classification.suggestion);
            if m.second_opinion.is_some() && r.second_opinion(i).is_none() {
                visible.to_mut().second_opinion = None;
            }
            visible
        }),
        refs: i.refs.query(&i.repo, path).inbound,
        duplicates,
        git_last: last,
    })
}
