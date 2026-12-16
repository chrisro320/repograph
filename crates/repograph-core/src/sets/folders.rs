use super::{candidates::structural, edit::{new_id, track_member_hash}};
use crate::{
    api::{AssetSet, CatalogFile, Scope, SetInfo, SetState, timestamp},
    catalog::Edit,
    error::invalid,
    index::Index,
    paths::{name, parent},
    scan::Repo,
};
use anyhow::Result;
use sha2::{Digest, Sha256};
use std::{collections::HashSet, time::SystemTime};

const FOLDER_RULE: &str = "rule:subject-folder";

pub fn membership_key<'a>(ordered_paths: impl Iterator<Item = &'a str>) -> String {
    let mut digest = Sha256::new();
    for path in ordered_paths {
        digest.update(path.as_bytes());
        digest.update([0]);
    }
    hex::encode(digest.finalize())
}

pub fn set_candidate_dismissal(c: &mut CatalogFile, key: &str, dismissed: bool) -> Result<Edit<()>> {
    if key.len() != 64 || !key.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
        return Err(invalid(crate::tr!("sets.invalid_candidate")));
    }
    let changed = if dismissed {
        c.dismissed_folder_sets.insert(key.to_owned())
    } else {
        c.dismissed_folder_sets.remove(key)
    };
    Ok(Edit { item: (), changed })
}

pub(super) fn remember_released(repo: &Repo, c: &mut CatalogFile, released: &[String]) {
    if released.is_empty() || repo.settings.config.sets.tool_default_words.is_empty() {
        return;
    }
    let directories: HashSet<_> = released.iter()
        .filter_map(|path| repo.file(path))
        .filter(|f| f.kind.media() && !f.noise)
        .map(|f| parent(&f.path))
        .filter(|dir| !dir.is_empty())
        .collect();
    if directories.is_empty() {
        return;
    }
    let (files, groups) = structural(repo, c, false, true, Some(&directories));
    for group in groups {
        c.dismissed_folder_sets.insert(membership_key(group.paths.iter().map(|&n| files[n].path.as_ref())));
    }
}

pub fn propose_folders(index: &Index, c: &mut CatalogFile) -> Result<Edit<()>> {
    let (files, groups) = structural(&index.repo, c, false, true, None);
    let mut changed = false;
    let mut now = None;
    for group in groups {
        let folder = group.folder.expect("folder candidate");
        let members = || group.paths.iter().map(|&n| files[n]);
        if !c.dismissed_folder_sets.is_empty()
            && c.dismissed_folder_sets.contains(&membership_key(members().map(|f| f.path.as_ref())))
        {
            continue;
        }
        if members().any(|f| index.repo.hash(f).is_none()) {
            continue;
        }
        let mut categories = members().map(|f| {
            let m = index.classification(c, f, Scope::Assets, None);
            m.category.filter(|_| !m.category_unknown)
        });
        let category = categories.next().flatten()
            .filter(|id| categories.all(|m| m == Some(*id))).map(str::to_owned);
        let now = now.get_or_insert_with(|| timestamp(SystemTime::now()));
        let id = new_id(c);
        let mut paths = Vec::with_capacity(group.paths.len());
        for f in members() {
            track_member_hash(&mut c.assets, &f.path, false, now, index.repo.hash(f))?;
            paths.push(f.path.to_string());
        }
        c.sets.insert(id.clone(), AssetSet {
            info: SetInfo {
                id,
                title: name(folder).to_owned(),
                state: SetState::Proposed,
                category,
                note: String::new(),
                reason: format!("{}{}", super::CLUE_PREFIX, serde_json::to_string(&group.clues)?),
                confidence: None,
                by: FOLDER_RULE.into(),
                created_at: now.clone(),
                updated_at: now.clone(),
            },
            members: paths,
            roles: Default::default(),
            cover: None,
        });
        changed = true;
    }
    Ok(Edit { item: (), changed })
}
