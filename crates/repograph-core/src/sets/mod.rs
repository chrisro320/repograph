mod candidates;
mod edit;
mod folders;
mod roles;
mod similar;
mod visual;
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
pub(crate) use candidates::grouping_key_changes;
pub(crate) use roles::{kind_role, role};
pub(crate) use edit::{confirm_members, members_follow, require_media, validate_catalog};
pub use edit::{confirm, create, dissolve, dissolve_indexed, patch, propose, propose_unowned, stack};
pub use folders::{membership_key, propose_folders, set_candidate_dismissal};
pub use similar::{folder_preview, similar};
use std::collections::{HashMap, HashSet};

const CLUE_PREFIX: &str = "repograph:clues:";
const CLUE_KEYS: &[&str] = &[
    "sets.clue_same_stem",
    "sets.clue_subject_folder",
    "sets.clue_untitled_dated",
    "sets.clue_untitled",
    "sets.clue_model_image",
    "sets.clue_common_words",
    "sets.clue_visual",
];

fn legacy_args(template: &str, mut text: &str) -> Option<Vec<(String, String)>> {
    let mut template = template;
    let mut args = Vec::new();
    while let Some(open) = template.find('{') {
        text = text.strip_prefix(&template[..open])?;
        let after = &template[open + 1..];
        let close = after.find('}')?;
        let name = &after[..close];
        template = &after[close + 1..];
        let next = template.split('{').next().unwrap_or("");
        let end = if next.is_empty() {
            if template.is_empty() { text.len() } else { return None; }
        } else {
            text.find(next)?
        };
        args.push((name.to_owned(), text[..end].to_owned()));
        text = &text[end..];
    }
    (text == template).then_some(args)
}

pub(crate) fn reason_in(info: &SetInfo, locale: crate::i18n::Locale) -> String {
    if info.by != "rule:subject-folder" {
        return info.reason.clone();
    }
    let separator = crate::i18n::text_in(locale, "sets.clue_separator", &[]);
    if let Some(raw) = info.reason.strip_prefix(CLUE_PREFIX) {
        if let Ok(clues) = serde_json::from_str::<Vec<candidates::Clue>>(raw)
            && clues.iter().all(|clue| CLUE_KEYS.contains(&clue.key.as_str()))
        {
            return clues.iter().map(|clue| clue.render_in(locale)).collect::<Vec<_>>().join(&separator);
        }
        return info.reason.clone();
    }
    let mut recognized = false;
    let parts = info.reason.split('；').map(|part| {
        CLUE_KEYS.iter().find_map(|key| {
            let template = crate::i18n::catalog(crate::i18n::Locale::ZhTw).get(*key)?;
            let args = legacy_args(template, part)?;
            recognized = true;
            Some(candidates::Clue { key: (*key).into(), args }.render_in(locale))
        }).unwrap_or_else(|| part.to_owned())
    }).collect::<Vec<_>>();
    if recognized { parts.join(&separator) } else { info.reason.clone() }
}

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
pub(crate) fn pending_target<'a>(
    set: Option<&'a AssetSet>,
    suggestion: Option<&'a Suggestion>,
) -> Option<Option<&'a str>> {
    match set {
        Some(s) => (s.info.state == SetState::Proposed).then_some(s.info.category.as_deref()),
        None => suggestion.map(|p| p.category.as_deref()),
    }
}

pub(crate) struct Presentation<'a> {
    policy: &'a crate::config::SetRules,
    pub set: &'a AssetSet,
    pub cover: &'a str,
    previews: [Option<((bool, i16), &'a str)>; 4],
    kinds: MediaKinds,
    matching_size: Option<usize>,
    matching_members: Option<Vec<&'a str>>,
}
impl<'a> Presentation<'a> {
    fn build(
        repo: &'a Repo,
        set: &'a AssetSet,
        matches: Option<&HashSet<&str>>,
        mut present: impl FnMut(&'a str) -> Option<FileKind>,
    ) -> Self {
        let policy = &repo.settings.config.sets;
        let fallback_kind = |p: &str| repo.settings.config.kind_override(p).unwrap_or_else(|| FileKind::of(p));
        let rank = |p: &str, kind| (
            kind != FileKind::Image || crate::kinds::extension(p).eq_ignore_ascii_case("svg"),
            role(policy, set.roles.get(p).map(String::as_str), p, kind).1,
        );
        let mut previews = [None; 4];
        let mut kinds = MediaKinds::default();
        let mut cover = None;
        for p in &set.members {
            if matches.is_some_and(|members| !members.contains(p.as_str())) {
                continue;
            }
            let Some(kind) = present(p) else {
                kinds.add(fallback_kind(p));
                continue;
            };
            kinds.add(kind);
            if set.cover.as_ref() == Some(p) {
                cover = Some(p.as_str());
            }
            let rank = rank(p, kind);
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
                    .min_by_key(|p| rank(p, fallback_kind(p)))
                    .expect("valid set has members")
            });
        Self {
            policy,
            set,
            cover,
            previews,
            kinds,
            matching_size: matches.map(HashSet::len),
            matching_members: matches.map(|members| set.members.iter()
                .map(String::as_str)
                .filter(|p| members.contains(p))
                .collect()),
        }
    }
    pub(crate) fn new(repo: &'a Repo, set: &'a AssetSet) -> Self {
        Self::build(repo, set, None, |p| repo.file(p).map(|f| f.kind))
    }
    pub(crate) fn matching(repo: &'a Repo, set: &'a AssetSet, members: &HashSet<&str>) -> Self {
        Self::build(repo, set, Some(members), |p| repo.file(p).map(|f| f.kind))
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
            role: role(self.policy, self.set.roles.get(f.path.as_ref()).map(String::as_str), &f.path, f.kind).0,
            size: self.set.members.len(),
            matching_size: self.matching_size,
            matching_members: self.matching_members.clone(),
            kinds: self.kinds,
            previews: std::array::from_fn(|_| previews.next()),
        }
    }
}
pub fn list<'a>(
    repo: &'a Repo,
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
            let v = Presentation::new(repo, set);
            SetSummary {
                info: &set.info,
                size: set.members.len(),
                cover: v.cover,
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
    let v = Presentation::build(&i.repo, set, None, |p| {
        if let Some(f) = i.repo.file(p)
            && i.repo.media_present(p).unwrap_or(false)
        {
            files.push(f);
            Some(f.kind)
        } else {
            missing.push(p);
            None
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
