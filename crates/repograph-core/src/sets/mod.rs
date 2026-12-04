mod candidates;
mod edit;
mod roles;
use crate::{
    api::*,
    assets,
    error::missing,
    hygiene::HygieneView,
    index::Index,
    scan::{FileEntry, Repo},
};
use anyhow::Result;
pub use candidates::candidates;
pub(crate) use edit::validate_catalog;
pub use edit::{confirm, create, dissolve, patch, propose};
use std::collections::HashMap;

pub(crate) fn ownership(c: &CatalogFile) -> HashMap<&str, &AssetSet> {
    c.sets
        .values()
        .flat_map(|set| set.members.iter().map(move |p| (p.as_str(), set)))
        .collect()
}
pub(crate) fn inherited(set: Option<&AssetSet>) -> Option<&str> {
    set.filter(|s| s.info.state == SetState::Confirmed)?
        .info
        .category
        .as_deref()
}
pub(crate) fn pending_targets<'a>(
    set: Option<&'a AssetSet>,
    suggestion: Option<&'a Suggestion>,
) -> impl Iterator<Item = Option<&'a str>> {
    let proposal = set
        .filter(|s| s.info.state == SetState::Proposed)
        .map(|s| s.info.category.as_deref());
    let exception = suggestion
        .filter(|p| set.is_none_or(|s| p.category != s.info.category))
        .map(|p| p.category.as_deref());
    proposal.into_iter().chain(exception)
}

pub(crate) struct Presentation<'a> {
    pub set: &'a AssetSet,
    pub cover: &'a str,
    previews: [Option<((bool, u8), &'a str)>; 4],
    kinds: MediaKinds,
    pending: usize,
}
impl<'a> Presentation<'a> {
    fn build(c: &CatalogFile, set: &'a AssetSet, mut present: impl FnMut(&'a str) -> bool) -> Self {
        let mut previews = [None; 4];
        let mut kinds = MediaKinds::default();
        let mut pending = 0;
        let mut cover = None;
        for p in &set.members {
            let kind = FileKind::of(p);
            kinds.add(kind);
            if c.assets
                .get(p)
                .and_then(|m| m.suggestion.as_ref())
                .is_some_and(|s| s.category != set.info.category)
            {
                pending += 1;
            }
            if !present(p) {
                continue;
            }
            if set.cover.as_ref() == Some(p) {
                cover = Some(p.as_str());
            }
            let rank = roles::rank(p, kind, roles::role(set, p, kind));
            if let Some(i) = previews
                .iter()
                .position(|slot| slot.is_none_or(|(r, _)| rank < r))
            {
                previews[i..].rotate_right(1);
                previews[i] = Some((rank, p.as_str()));
            }
        }
        let cover = cover
            .or(previews[0].map(|(_, p)| p))
            .or(set.cover.as_deref())
            .unwrap_or_else(|| {
                set.members
                    .iter()
                    .min_by_key(|p| {
                        let kind = FileKind::of(p);
                        roles::rank(p, kind, roles::role(set, p, kind))
                    })
                    .expect("valid set has members")
            });
        Self {
            set,
            cover,
            previews,
            kinds,
            pending,
        }
    }
    pub(crate) fn new(repo: &Repo, c: &CatalogFile, set: &'a AssetSet) -> Self {
        Self::build(c, set, |p| repo.file(p).is_some())
    }
    pub(crate) fn reference(&self, f: &FileEntry) -> SetRef<'a> {
        let mut previews = self
            .previews
            .iter()
            .flatten()
            .map(|(_, p)| *p)
            .filter(|p| *p != f.path.as_ref());
        SetRef {
            id: &self.set.info.id,
            title: &self.set.info.title,
            state: self.set.info.state,
            role: roles::role(self.set, &f.path, f.kind),
            size: self.set.members.len(),
            kinds: self.kinds,
            pending_members: self.pending,
            previews: std::array::from_fn(|_| previews.next()),
        }
    }
}
pub fn list<'a>(
    repo: &Repo,
    c: &'a CatalogFile,
    revision: &'a str,
    state: Option<SetState>,
    q: Option<&str>,
) -> SetList<'a> {
    let query = q.filter(|s| !s.is_empty()).map(str::to_lowercase);
    let mut items: Vec<_> = c
        .sets
        .values()
        .filter(|s| {
            state.is_none_or(|state| state == s.info.state)
                && query.as_ref().is_none_or(|q| {
                    s.info.title.to_lowercase().contains(q)
                        || s.info.id.contains(q)
                        || s.info
                            .category
                            .as_ref()
                            .is_some_and(|v| v.to_lowercase().contains(q))
                        || s.members.iter().any(|p| p.to_lowercase().contains(q))
                })
        })
        .map(|set| {
            let v = Presentation::new(repo, c, set);
            SetSummary {
                info: &set.info,
                size: set.members.len(),
                cover: v.cover,
                pending_members: v.pending,
                kinds: v.kinds,
            }
        })
        .collect();
    items.sort_unstable_by(|a, b| (&a.info.title, &a.info.id).cmp(&(&b.info.title, &b.info.id)));
    SetList { revision, items }
}
pub fn detail<'a>(
    i: &'a Index,
    h: &'a HygieneView,
    c: &'a CatalogFile,
    revision: &'a str,
    id: &str,
) -> Result<SetDetail<'a>> {
    let set = c.sets.get(id).ok_or_else(|| missing(id))?;
    let mut missing = Vec::new();
    let mut files = Vec::with_capacity(set.members.len());
    let v = Presentation::build(c, set, |p| {
        if let Some(f) = i.repo.file(p)
            && i.repo.disk(p).is_ok_and(|disk| disk.is_file())
        {
            files.push(f);
            true
        } else {
            missing.push(p);
            false
        }
    });
    let items = files
        .into_iter()
        .map(|f| {
            let reference = v.reference(f);
            SetMember {
                role: reference.role,
                item: assets::item(i, h, c, f, Some(set), Some(reference)),
            }
        })
        .collect();
    Ok(SetDetail {
        set,
        revision,
        cover_path: v.cover,
        items,
        missing,
    })
}
