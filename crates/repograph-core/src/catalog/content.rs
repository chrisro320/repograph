use super::{CatalogStore, Edit};
use crate::{
    api::{AssetMeta, AssetStatus, CatalogFile, EffectiveStatus, Scope, Suggestion},
    index::Index,
    scan::{ContentHash, FileEntry, Repo},
};
use anyhow::Result;
use std::{borrow::Cow, collections::HashMap};

impl crate::api::SecondOpinion {
    pub fn matches(&self, first: Option<&Suggestion>, hash: Option<ContentHash>) -> bool {
        hash == Some(self.sha256) && first.or(self.accepted_first.as_ref()).is_some_and(|s| s.sha256 == hash && s.at == self.suggestion_at)
    }
}
impl CatalogFile {
    pub(crate) fn remap_links(&mut self, destination: impl Fn(Scope, &str) -> Option<String>) -> bool {
        let mut changed = false;
        for meta in self.docs.values_mut() {
            if let Some(path) = &mut meta.replaced_by
                && let Some(new) = destination(Scope::Docs, path)
            {
                *path = new;
                changed = true;
            }
        }
        for set in self.sets.values_mut() {
            for member in &mut set.members {
                if let Some(new) = destination(Scope::Assets, member) {
                    if let Some(role) = set.roles.remove(member) {
                        set.roles.insert(new.clone(), role);
                    }
                    if set.cover.as_ref() == Some(member) {
                        set.cover = Some(new.clone());
                    }
                    *member = new;
                    changed = true;
                }
            }
        }
        changed
    }

    pub fn opinion(&self, scope: Scope, path: &str, s: &Suggestion, hash: impl FnOnce() -> Option<ContentHash>) -> Option<&crate::api::SecondOpinion> {
        let o = match scope { Scope::Assets => self.assets.get(path)?.second_opinion.as_ref()?, Scope::Docs => self.docs.get(path)?.second_opinion.as_ref()? };
        o.matches(Some(s), hash()).then_some(o)
    }
}
impl Suggestion {
    pub fn disputed(&self, opinion: Option<&crate::api::SecondOpinion>) -> bool {
        opinion.map_or_else(|| self.by.starts_with("batch:"), |o| self.category.is_none() || self.category != o.category || self.confidence < 0.8 || o.confidence < 0.8)
    }
    pub(crate) fn current(&self, hash: Option<ContentHash>) -> bool {
        self.sha256
            .zip(hash)
            .is_none_or(|(saved, current)| saved == current)
    }
}
impl AssetMeta {
    pub(crate) fn effective_status(
        &self,
        hash: impl FnOnce() -> Option<ContentHash>,
    ) -> EffectiveStatus {
        if self.status == EffectiveStatus::Status(AssetStatus::Approved)
            && self
                .status_sha256
                .is_some_and(|saved| hash().is_some_and(|current| saved != current))
        {
            EffectiveStatus::Status(AssetStatus::InReview)
        } else {
            self.status
        }
    }
    pub(crate) fn visible(&self, suggestion: Option<&Suggestion>) -> Cow<'_, Self> {
        if suggestion.is_none() && self.suggestion.is_some() {
            let mut m = self.clone();
            m.suggestion = None;
            Cow::Owned(m)
        } else {
            Cow::Borrowed(self)
        }
    }
}

impl Repo {
    pub(crate) fn pending_suggestion<'a>(
        &self,
        f: &FileEntry,
        s: Option<&'a Suggestion>,
    ) -> Option<&'a Suggestion> {
        s.filter(|s| s.sha256.is_none() || s.current(self.hash(f)))
    }

    pub fn mask_void_suggestion(&self, path: &str, s: &mut Option<Suggestion>) {
        if s.as_ref()
            .is_some_and(|s| s.sha256.is_some() && !s.current(self.live_hash(path).ok()))
        {
            *s = None;
        }
    }
}

fn fill(slot: &mut Option<ContentHash>, hash: ContentHash) -> bool {
    if slot.is_some() {
        return false;
    }
    *slot = Some(hash);
    true
}
fn backfill(c: &mut CatalogFile, repo: &Repo) -> bool {
    let mut changed = false;
    for path in c.sets.values().flat_map(|s| &s.members) {
        if !c.assets.contains_key(path)
            && let Some(hash) = repo.file(path).and_then(|f| repo.hash(f))
        {
            c.assets.insert(
                path.clone(),
                AssetMeta {
                    sha256: Some(hash),
                    ..Default::default()
                },
            );
            changed = true;
        }
    }
    for (path, m) in &mut c.assets {
        if let Some(hash) = repo.file(path).and_then(|f| repo.hash(f)) {
            changed |= fill(&mut m.sha256, hash);
            if m.status == EffectiveStatus::Status(AssetStatus::Approved) {
                changed |= fill(&mut m.status_sha256, hash);
            }
            if let Some(s) = &mut m.suggestion {
                changed |= fill(&mut s.sha256, hash);
            }
        }
    }
    for (path, m) in &mut c.docs {
        if let Some(hash) = repo.file(path).and_then(|f| repo.hash(f)) {
            changed |= fill(&mut m.sha256, hash);
            if let Some(s) = &mut m.suggestion {
                changed |= fill(&mut s.sha256, hash);
            }
        }
    }
    changed
}

fn carry(c: &mut CatalogFile, repo: &Repo, previous: Option<&Repo>) -> Result<usize> {
    let mut held = None;
    let mut missing = HashMap::new();
    for (scope, path, hash) in c
        .assets
        .iter()
        .map(|(p, m)| (Scope::Assets, p, m.sha256))
        .chain(c.docs.iter().map(|(p, m)| (Scope::Docs, p, m.sha256)))
    {
        if let Some(hash) = hash
            && repo.file(path).is_none()
            && !repo.linked_media.iter().any(|link| crate::paths::below(path, &link.path))
        {
            if scope == Scope::Assets {
                let paths = match &held {
                    Some(paths) => paths,
                    None => held.insert(crate::cleanup::held_paths(&repo.root)?),
                };
                if paths.contains(path) {
                    continue;
                }
            }
            missing
                .entry((scope, hash))
                .and_modify(|old| *old = None)
                .or_insert(Some(path));
        }
    }
    if missing.is_empty() {
        return Ok(0);
    }
    let mut destinations = HashMap::new();
    let assets = missing.keys().any(|(s, _)| *s == Scope::Assets);
    let docs = missing.keys().any(|(s, _)| *s == Scope::Docs);
    for f in &repo.files {
        let path = f.path.as_ref();
        let scope = match f.scope {
            Some(Scope::Assets) if assets && !c.assets.contains_key(path) => Scope::Assets,
            Some(Scope::Docs) if docs && !c.docs.contains_key(path) => Scope::Docs,
            _ => continue,
        };
        if f.is_linked() || previous.is_some_and(|old| old.file(path).is_some()) {
            continue;
        }
        if let Some(hash) = repo.hash(f)
            && let Some(Some(old)) = missing.get(&(scope, hash))
        {
            destinations
                .entry(*old)
                .and_modify(|dest| *dest = None)
                .or_insert(Some((scope, path)));
        }
    }
    let moves: HashMap<_, _> = destinations
        .into_iter()
        .filter_map(|(old, dest)| dest.map(|d| (old.clone(), d)))
        .collect();
    for (old, &(scope, new)) in &moves {
        match scope {
            Scope::Assets => {
                let m = c.assets.remove(old).expect("missing asset");
                c.assets.insert(new.into(), m);
            }
            Scope::Docs => {
                let m = c.docs.remove(old).expect("missing doc");
                c.docs.insert(new.into(), m);
            }
        }
    }
    if !moves.is_empty() {
        c.remap_links(|scope, path| {
            let &(kind, new) = moves.get(path)?;
            (kind == scope).then(|| new.to_owned())
        });
    }
    Ok(moves.len())
}

impl CatalogStore {
    pub fn reconcile(&self, index: &Index, previous: Option<&Repo>) -> Result<usize> {
        let repo = &index.repo;
        self.patch(None, |c| {
            let filled = backfill(c, repo);
            let carried = carry(c, repo, previous)?;
            let proposals = crate::sets::propose_folders(index, c)?;
            Ok(Edit {
                changed: filled || carried != 0 || proposals.changed,
                item: carried,
            })
        })
        .map(|(_, carried)| carried)
    }
}
