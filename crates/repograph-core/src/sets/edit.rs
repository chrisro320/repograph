use crate::{
    api::*,
    catalog::Edit,
    config::Config,
    error::{invalid, missing},
    index::Index,
    paths::{name, normalize, parent},
    scan::{ContentHash, Repo},
};
use anyhow::Result;
use serde::Deserialize;
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    time::SystemTime,
};

pub(crate) fn validate_catalog(c: &CatalogFile) -> Result<()> {
    let mut owners = HashMap::new();
    for (id, set) in &c.sets {
        if id != &set.info.id || set.members.is_empty() {
            return Err(invalid(crate::tr!("sets.bad_identity", id = id)));
        }
        for path in &set.members {
            if normalize(path)?.as_ref() != path || !FileKind::of(path).media() {
                return Err(invalid(crate::tr!("sets.invalid_media_path", id = id, path = path)));
            }
            if owners.insert(path, id).is_some() {
                return Err(invalid(crate::tr!("sets.multiple_membership", path = path)));
            }
        }
        for path in set.cover.iter().chain(set.roles.keys()) {
            if owners.get(path) != Some(&id) {
                return Err(invalid(crate::tr!("sets.cover_not_member", id = id, path = path)));
            }
        }
    }
    Ok(())
}

fn category(config: &Config, c: Option<&str>) -> Result<()> {
    config.taxonomy.check_category(Scope::Assets, c)
}
pub(crate) fn require_media(repo: &Repo, path: &str) -> Result<()> {
    if normalize(path)?.as_ref() != path
        || !repo.file(path).is_some_and(|f| f.kind.media())
        || !repo.media_present(path)?
    {
        return Err(invalid(crate::tr!("sets.media_not_indexed", path = path)));
    }
    Ok(())
}
fn check_input(
    repo: &Repo,
    input: &SetCreateInput,
    roles: &BTreeMap<String, SetRole>,
    protected: &HashSet<&str>,
    protect_proposed: bool,
    minimum: usize,
) -> Result<()> {
    let mut errors = Vec::new();
    if input.title.trim().is_empty() {
        errors.push(crate::tr!("sets.name_required").into());
    }
    if let Err(e) = category(&repo.settings.config, input.category.as_deref()) {
        errors.push(e.to_string());
    }
    let mut unique = HashSet::with_capacity(input.paths.len());
    for path in &input.paths {
        if !unique.insert(path) {
            errors.push(crate::tr!("sets.duplicate_member", path = path));
        }
        if let Err(e) = require_media(repo, path) {
            errors.push(e.to_string());
        }
        if protected.contains(path.as_str()) {
            let kind = if protect_proposed { crate::tr!("sets.other_set") } else { crate::tr!("sets.confirmed_set") };
            errors.push(crate::tr!("sets.member_of_set", path = path, kind = kind));
        }
    }
    if unique.is_empty() {
        errors.push(crate::tr!("sets.one_member_required").into());
    } else if unique.len() < minimum {
        errors.push(crate::tr!("sets.two_members_required").into());
    }
    for id in roles.values().filter(|id| !repo.settings.config.sets.known_role(id)) {
        errors.push(crate::tr!("sets.unknown_role", id = id));
    }
    for p in roles.keys().filter(|p| !unique.contains(p)) {
        errors.push(crate::tr!("sets.role_not_member", path = p));
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(invalid(errors.join(&crate::tr!("sets.clue_separator"))))
    }
}
pub(super) fn new_id(c: &CatalogFile) -> String {
    loop {
        let id = format!("set-{}", hex::encode(&uuid::Uuid::new_v4().as_bytes()[..4]));
        if !c.sets.contains_key(&id) {
            return id;
        }
    }
}
fn keep_inherited(
    assets: &mut BTreeMap<String, AssetMeta>,
    set: &AssetSet,
    paths: &[String],
    now: &str,
) {
    let Some(category) = super::inherited(Some(set)) else { return };
    for path in paths {
        let meta = assets.entry(path.clone()).or_default();
        if meta.category.is_some() && meta.category_source.is_some() {
            continue;
        }
        meta.category = Some(category.to_owned());
        meta.category_source = Some(CatalogSource::Human);
        now.clone_into(&mut meta.updated_at);
    }
}
fn remove_members(set: &mut AssetSet, paths: &HashSet<&str>, now: &str) -> Vec<String> {
    let removed: Vec<_> = set.members.extract_if(.., |p| paths.contains(p.as_str())).collect();
    if removed.is_empty() {
        return removed;
    }
    set.roles.retain(|p, _| !paths.contains(p.as_str()));
    if set.cover.as_deref().is_some_and(|p| paths.contains(p)) {
        set.cover = None;
    }
    now.clone_into(&mut set.info.updated_at);
    removed
}
fn move_out(
    c: &mut CatalogFile,
    paths: &HashSet<&str>,
    except: Option<&str>,
    destination_categorized: bool,
    now: &str,
) -> Vec<String> {
    let mut released = Vec::new();
    if paths.is_empty() {
        return released;
    }
    c.sets.retain(|id, set| {
        if Some(id.as_str()) == except {
            return true;
        }
        let moved = remove_members(set, paths, now);
        if moved.is_empty() {
            return true;
        }
        if !destination_categorized {
            keep_inherited(&mut c.assets, set, &moved, now);
        }
        if set.members.len() >= 2 {
            return true;
        }
        keep_inherited(&mut c.assets, set, &set.members, now);
        released.append(&mut set.members);
        false
    });
    released
}
fn track_member(
    repo: &Repo,
    assets: &mut BTreeMap<String, AssetMeta>,
    path: &str,
    clear: bool,
    now: &str,
) -> Result<bool> {
    let hash = repo.file(path).map(|_| repo.live_hash(path)).transpose()?;
    track_member_hash(assets, path, clear, now, hash)
}
pub(super) fn track_member_hash(
    assets: &mut BTreeMap<String, AssetMeta>,
    path: &str,
    clear: bool,
    now: &str,
    hash: Option<ContentHash>,
) -> Result<bool> {
    let m = match assets.get_mut(path) {
        Some(m) => m,
        None if hash.is_none() => return Ok(false),
        None => assets.entry(path.into()).or_default(),
    };
    let cleared = clear && m.suggestion.take().is_some();
    if cleared || hash.is_some() && m.sha256 != hash {
        if hash.is_some() {
            m.sha256 = hash;
        }
        now.clone_into(&mut m.updated_at);
        return Ok(true);
    }
    Ok(false)
}
pub(crate) fn members_follow(assets: &mut BTreeMap<String, AssetMeta>, set: &AssetSet, now: &str) -> bool {
    if set.info.state != SetState::Confirmed {
        return false;
    }
    let mut changed = false;
    for path in &set.members {
        let Some(m) = assets.get_mut(path) else {
            continue;
        };
        let category = m.category.take().is_some();
        let source = m.category_source.take().is_some();
        let suggestion = m.suggestion.take().is_some();
        if category || source || suggestion {
            now.clone_into(&mut m.updated_at);
            changed = true;
        }
    }
    changed
}
pub fn create(repo: &Repo, c: &mut CatalogFile, input: &SetCreateInput) -> Result<Edit<String>> {
    let roles = BTreeMap::new();
    check_input(repo, input, &roles, &HashSet::new(), false, 1)?;
    insert_confirmed(repo, c, input.title.clone(), input.category.clone(), input.paths.clone())
}

fn insert_confirmed(repo: &Repo, c: &mut CatalogFile, title: String, category: Option<String>, paths: Vec<String>) -> Result<Edit<String>> {
    let now = timestamp(SystemTime::now());
    let released = move_out(
        c,
        &paths.iter().map(String::as_str).collect(),
        None,
        category.is_some(),
        &now,
    );
    let set = AssetSet {
        info: SetInfo {
            id: new_id(c),
            title,
            state: SetState::Confirmed,
            category,
            note: String::new(),
            reason: String::new(),
            confidence: None,
            by: "human".into(),
            created_at: now.clone(),
            updated_at: now.clone(),
        },
        members: paths,
        cover: None,
        roles: BTreeMap::new(),
    };
    for path in &set.members {
        track_member(repo, &mut c.assets, path, true, &now)?;
    }
    let id = set.info.id.clone();
    c.sets.insert(id.clone(), set);
    super::folders::remember_released(repo, c, &released);
    Ok(Edit {
        item: id,
        changed: true,
    })
}

pub fn stack(index: &Index, c: &mut CatalogFile, input: &SetStackInput) -> Result<Edit<String>> {
    let repo = &index.repo;
    match (&input.source, &input.target) {
        (StackItem::Path(from), StackItem::Path(to)) => {
            if from == to {
                return Err(invalid(crate::tr!("sets.stack_self_file")));
            }
            require_media(repo, from)?;
            require_media(repo, to)?;
            let owner = c.sets.values().find(|s| s.members.contains(to));
            let file = repo.file(to).expect("indexed media");
            let cat = index.classification(c, file, Scope::Assets, owner).category;
            category(&repo.settings.config, cat)?;
            let dir = parent(to);
            let title = if dir == parent(from) && super::candidates::is_subject_folder(repo, dir) {
                name(dir)
            } else {
                std::path::Path::new(name(to)).file_stem().and_then(|s| s.to_str()).unwrap_or(name(to))
            };
            insert_confirmed(repo, c, title.to_owned(), cat.map(str::to_owned), vec![to.clone(), from.clone()])
        }
        (StackItem::Path(path), StackItem::Set(id)) | (StackItem::Set(id), StackItem::Path(path)) => {
            let set = c.sets.get(id).ok_or_else(|| missing(id))?;
            if set.members.contains(path) {
                return Err(invalid(crate::tr!("sets.already_member")));
            }
            require_media(repo, path)?;
            let now = timestamp(SystemTime::now());
            let categorized = super::inherited(Some(set)).is_some();
            let released = move_out(c, &HashSet::from([path.as_str()]), Some(id), categorized, &now);
            track_member(repo, &mut c.assets, path, false, &now)?;
            let set = c.sets.get_mut(id).expect("receiver was excluded from removal");
            set.members.push(path.clone());
            set.info.updated_at = now;
            super::folders::remember_released(repo, c, &released);
            Ok(Edit { item: id.clone(), changed: true })
        }
        (StackItem::Set(from), StackItem::Set(to)) => {
            if from == to {
                return Err(invalid(crate::tr!("sets.stack_self_set")));
            }
            let size = |id: &str| c.sets.get(id).map(|s| s.members.len()).ok_or_else(|| missing(id));
            let (keep, remove) = if size(from)? > size(to)? { (from, to) } else { (to, from) };
            let donor = c.sets.remove(remove).expect("both sets exist");
            let set = c.sets.get_mut(keep).expect("sets are distinct");
            let now = timestamp(SystemTime::now());
            if super::inherited(Some(set)).is_none() {
                keep_inherited(&mut c.assets, &donor, &donor.members, &now);
            }
            set.members.extend(donor.members);
            set.roles.extend(donor.roles);
            set.info.updated_at = now;
            Ok(Edit { item: keep.clone(), changed: true })
        }
    }
}
pub(crate) fn confirm_members(
    repo: &Repo,
    assets: &mut BTreeMap<String, AssetMeta>,
    set: &mut AssetSet,
    now: &str,
) -> Result<bool> {
    let proposed = set.info.state == SetState::Proposed;
    set.info.state = SetState::Confirmed;
    let mut changed = proposed;
    for path in &set.members {
        changed |= track_member(repo, assets, path, true, now)?;
    }
    Ok(changed)
}
pub fn confirm(
    repo: &Repo,
    c: &mut CatalogFile,
    id: &str,
    input: &SetConfirmInput,
) -> Result<Edit<()>> {
    let config = &repo.settings.config;
    let set = c.sets.get_mut(id).ok_or_else(|| missing(id))?;
    match &input.category {
        Change::Set(new) => category(config, new.as_deref())?,
        Change::Keep if set.info.state == SetState::Proposed => {
            category(config, set.info.category.as_deref())?
        }
        Change::Keep => (),
    }
    let mut changed = input.category.apply(&mut set.info.category);
    let now = timestamp(SystemTime::now());
    changed |= confirm_members(repo, &mut c.assets, set, &now)?;
    if changed {
        set.info.updated_at = now;
    }
    Ok(Edit { changed, item: () })
}
fn release_set(c: &mut CatalogFile, id: &str, now: &str) -> Result<Vec<String>> {
    let mut set = c.sets.remove(id).ok_or_else(|| missing(id))?;
    keep_inherited(&mut c.assets, &set, &set.members, now);
    set.members.sort_unstable();
    c.dismissed_folder_sets.insert(super::membership_key(set.members.iter().map(String::as_str)));
    Ok(set.members)
}
pub fn dissolve(c: &mut CatalogFile, id: &str) -> Result<()> {
    release_set(c, id, &timestamp(SystemTime::now())).map(drop)
}
pub fn dissolve_indexed<'a>(repo: &Repo, c: &mut CatalogFile, ids: impl IntoIterator<Item = &'a str>) -> Result<()> {
    let now = timestamp(SystemTime::now());
    let mut released = Vec::new();
    for id in ids {
        released.extend(release_set(c, id, &now)?);
    }
    super::folders::remember_released(repo, c, &released);
    Ok(())
}
pub fn patch(repo: &Repo, c: &mut CatalogFile, id: &str, patch: &SetPatch) -> Result<Edit<bool>> {
    let set = c.sets.get(id).ok_or_else(|| missing(id))?;
    if let Change::Set(title) = &patch.title
        && title.trim().is_empty()
    {
        return Err(invalid(crate::tr!("sets.name_required_period")));
    }
    if let Change::Set(new) = &patch.category {
        category(&repo.settings.config, new.as_deref())?;
    }
    if let Some(id) = patch.roles.values().flatten().find(|id| !repo.settings.config.sets.known_role(id)) {
        return Err(invalid(crate::tr!("sets.unknown_role", id = id)));
    }
    let remove: HashSet<_> = patch.remove.iter().map(String::as_str).collect();
    let mut members: HashSet<_> = set
        .members
        .iter()
        .map(String::as_str)
        .filter(|p| !remove.contains(p))
        .collect();
    let mut add = Vec::new();
    for path in &patch.add {
        if remove.contains(path.as_str()) {
            return Err(invalid(crate::tr!("sets.add_remove_conflict", path = path)));
        }
        if members.insert(path) {
            require_media(repo, path)?;
            add.push(path.as_str());
        }
    }
    for p in patch
        .roles
        .iter()
        .filter(|(_, role)| role.is_some())
        .map(|(p, _)| p.as_str())
        .chain(match &patch.cover {
            Change::Set(p) => p.as_deref(),
            _ => None,
        })
    {
        if !members.contains(p) {
            return Err(invalid(crate::tr!("sets.cover_role_not_member", path = p)));
        }
    }
    let dissolves = members.len() < 2 && set.members.iter().any(|path| remove.contains(path.as_str()));
    let now = timestamp(SystemTime::now());
    let categorized = !dissolves && super::inherited(Some(set)).is_some();
    let mut released = move_out(c, &add.iter().copied().collect(), Some(id), categorized, &now);
    for path in &add {
        track_member(repo, &mut c.assets, path, false, &now)?;
    }
    if dissolves {
        released.extend(release_set(c, id, &now)?);
        super::folders::remember_released(repo, c, &released);
        return Ok(Edit {
            item: false,
            changed: true,
        });
    }
    let set = c.sets.get_mut(id).expect("target not moved");
    let removed = remove_members(set, &remove, &now);
    let mut changed = !removed.is_empty() || !add.is_empty();
    keep_inherited(&mut c.assets, set, &removed, &now);
    released.extend(removed);
    set.members.extend(add.into_iter().map(str::to_owned));
    changed |= patch.title.apply(&mut set.info.title);
    changed |= patch.category.apply(&mut set.info.category);
    if matches!(patch.category, Change::Set(_)) {
        changed |= members_follow(&mut c.assets, set, &now);
    }
    changed |= patch.note.apply(&mut set.info.note);
    changed |= patch.cover.apply(&mut set.cover);
    for (path, role) in &patch.roles {
        if set.roles.get(path) != role.as_ref() {
            match role {
                Some(r) => {
                    set.roles.insert(path.clone(), r.clone());
                }
                None => {
                    set.roles.remove(path);
                }
            }
            changed = true;
        }
    }
    if changed {
        set.info.updated_at = now;
    }
    super::folders::remember_released(repo, c, &released);
    Ok(Edit {
        item: true,
        changed,
    })
}

#[derive(Deserialize)]
struct Proposal {
    #[serde(flatten)]
    input: SetCreateInput,
    #[serde(default)]
    roles: BTreeMap<String, SetRole>,
    #[serde(default)]
    hashes: BTreeMap<String, ContentHash>,
    reason: String,
    confidence: f64,
}
pub fn propose(
    repo: &Repo,
    c: &mut CatalogFile,
    input: &SetProposalSubmission,
    by: &str,
) -> Result<Edit<SetProposalResult>> {
    propose_inner(repo, c, input, by, false)
}

pub fn propose_unowned(
    repo: &Repo,
    c: &mut CatalogFile,
    input: &SetProposalSubmission,
    by: &str,
) -> Result<Edit<SetProposalResult>> {
    propose_inner(repo, c, input, by, true)
}

fn propose_inner(
    repo: &Repo,
    c: &mut CatalogFile,
    input: &SetProposalSubmission,
    by: &str,
    protect_proposed: bool,
) -> Result<Edit<SetProposalResult>> {
    if by.trim().is_empty() {
        return Err(invalid(crate::tr!("sets.proposer_required")));
    }
    let protected: HashSet<_> = c
        .sets
        .values()
        .filter(|s| protect_proposed || s.info.state == SetState::Confirmed)
        .flat_map(|s| s.members.iter().map(String::as_str))
        .collect();
    let mut result = SetProposalResult::default();
    let mut valid = Vec::new();
    for (index, raw) in input.items.iter().enumerate() {
        let row = Proposal::deserialize(raw)
            .map_err(anyhow::Error::from)
            .and_then(|p| {
                check_input(repo, &p.input, &p.roles, &protected, protect_proposed, 2)?;
                if p.reason.trim().is_empty() || !(0.0..=1.0).contains(&p.confidence) {
                    return Err(invalid(crate::tr!("sets.invalid_proposal")));
                }
                let mut verified = BTreeMap::new();
                if !p.hashes.is_empty() {
                    for path in &p.input.paths {
                        let Some(expected) = p.hashes.get(path) else {
                            return Err(invalid(crate::tr!("sets.member_hash_missing", path = path)));
                        };
                        let actual = repo.live_hash(path)?;
                        if actual != *expected {
                            return Err(invalid(crate::tr!("sets.member_changed", path = path)));
                        }
                        verified.insert(path.clone(), actual);
                    }
                    for path in p.hashes.keys() {
                        if !p.input.paths.contains(path) {
                            return Err(invalid(crate::tr!("sets.hash_not_member", path = path)));
                        }
                    }
                }
                Ok((p, verified))
            });
        match row {
            Ok(pair) => valid.push(pair),
            Err(e) => result.rejected.push(SetRejection {
                index,
                error: e.to_string(),
            }),
        }
    }
    let now = timestamp(SystemTime::now());
    let mut taken = HashSet::new();
    for (p, verified) in valid.iter_mut().rev() {
        p.input
            .paths
            .retain(|path| taken.insert(repo.file(path).expect("validated member").path.as_ref()));
        p.roles.retain(|path, _| p.input.paths.contains(path));
        verified.retain(|path, _| p.input.paths.contains(path));
    }
    if !protect_proposed {
        move_out(c, &taken, None, false, &now);
    }
    for (p, mut verified) in valid.into_iter().filter(|(p, _)| p.input.paths.len() >= 2) {
        let set = AssetSet {
            info: SetInfo {
                id: new_id(c),
                title: p.input.title,
                state: SetState::Proposed,
                category: p.input.category,
                note: String::new(),
                reason: p.reason,
                confidence: Some(p.confidence),
                by: by.into(),
                created_at: now.clone(),
                updated_at: now.clone(),
            },
            members: p.input.paths,
            roles: p.roles,
            cover: None,
        };
        for path in &set.members {
            if let Some(hash) = verified.remove(path) {
                track_member_hash(&mut c.assets, path, false, &now, Some(hash))?;
            } else {
                track_member(repo, &mut c.assets, path, false, &now)?;
            }
        }
        c.sets.insert(set.info.id.clone(), set);
        result.written += 1;
    }
    Ok(Edit {
        changed: result.written != 0,
        item: result,
    })
}
