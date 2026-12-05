use super::{candidates::structural, edit::{new_id, track_member_hash}};
use crate::{
    api::{AssetSet, CatalogFile, Scope, SetInfo, SetState, timestamp},
    catalog::Edit,
    index::Index,
    paths::name,
};
use anyhow::Result;
use sha2::{Digest, Sha256};
use std::time::SystemTime;

const FOLDER_RULE: &str = "rule:subject-folder";

/// Grouping is a decision about the members, not about an image revision, title or category.
fn membership_key<'a>(ordered_paths: impl Iterator<Item = &'a str>) -> String {
    let mut digest = Sha256::new();
    for path in ordered_paths {
        digest.update(path.as_bytes());
        digest.update([0]);
    }
    hex::encode(digest.finalize())
}

pub(super) fn remember_dissolution(c: &mut CatalogFile, mut set: AssetSet) {
    if set.info.by == FOLDER_RULE {
        set.members.sort_unstable();
        c.dismissed_folder_sets.insert(membership_key(set.members.iter().map(String::as_str)));
    }
}

/// Run against the locked catalog: both confirmed and proposed ownership precede discovery.
/// No image-similarity pass is involved, so it cannot promote or extend a structural candidate.
pub fn propose_folders(index: &Index, c: &mut CatalogFile) -> Result<Edit<()>> {
    let (files, groups) = structural(&index.repo, c, false, true);
    let mut changed = false;
    let mut now = None;
    for group in groups {
        let folder = group.folder.expect("folder candidate");
        // Structural paths are unique and sorted by file ordinal (repository path order).
        let members = || group.paths.iter().map(|&n| files[n]);
        if !c.dismissed_folder_sets.is_empty()
            && c.dismissed_folder_sets.contains(&membership_key(members().map(|f| f.path.as_ref())))
        {
            continue;
        }
        // Do not write a partial group if a member disappeared during the scan. Hashes are
        // cached on the index; storing them with the new members also enables move carry-over.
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
                reason: group.clues.join("；"),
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
