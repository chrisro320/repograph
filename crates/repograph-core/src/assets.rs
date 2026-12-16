mod cache;
mod order;
pub use cache::PageCache;

use crate::{
    api::*,
    error::{invalid, missing},
    index::Index,
    kinds::extension,
    paths::name,
    scan::FileEntry,
};
use anyhow::Result;

#[derive(Clone, Copy, PartialEq, Eq)]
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
    pub descendants: bool,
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
            descendants: true,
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
fn category_matches(filter: &str, category: Option<&str>, descendants: bool) -> bool {
    match category {
        None => filter == "_none",
        Some(id) => filter != "_none" && if descendants { crate::paths::below(id, filter) } else { id == filter },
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
            linked: f.is_linked(),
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
    reusable: &mut bool,
) -> Option<Row<'a>> {
    if !f.kind.media()
        || f.noise && (!q.include_noise || q.suggestion.is_some())
        || !matches(q.kind, Some(f.kind.as_str())) && !(matches(q.kind, Some("psd"))
            && ["psd", "psb"].iter().any(|ext| extension(&f.path).eq_ignore_ascii_case(ext)))
    {
        return None;
    }
    let filters_suggestion = (q.suggested || q.suggestion.is_some()) && !(q.collapse && set.is_some());
    if *reusable
        && (q.status.is_some() || filters_suggestion)
        && !f.private_key
        && f.sha256.get().is_none()
        && let Some(meta) = c.assets.get(f.path.as_ref())
        && (q.status.is_some()
            && meta.status == EffectiveStatus::Status(AssetStatus::Approved)
            && meta.status_sha256.is_some()
            || filters_suggestion && meta.suggestion.as_ref().is_some_and(|s| s.sha256.is_some()))
    {
        *reusable = i.repo.hash(f).is_some();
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
            .is_some_and(|target| q.suggestion.is_none_or(|id| category_matches(id, target, true)))
        || q.tag.is_some_and(|csv| {
            !csv.split(',')
                .all(|id| r.meta.is_some_and(|m| m.tags.iter().any(|t| t == id)))
        })
        || q.category.is_some_and(|csv| {
            !csv.split(',')
                .any(|s| category_matches(s, r.classification.category, q.descendants))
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
    let ordered = order::build(i, h, c, q, false)?;
    Ok(ordered.project(i, h, c, q))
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
