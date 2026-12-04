use super::candidates::is_subject_folder;
use crate::{
    api::*,
    assets,
    error::missing,
    hygiene::HygieneView,
    index::Index,
    paths::{name, parent},
    thumbs::fingerprints::FingerprintIndex,
};
use anyhow::Result;
use std::collections::HashMap;

const MAX_DISTANCE: u32 = 8;

pub fn similar<'a>(
    i: &'a Index,
    h: &'a HygieneView,
    c: &'a CatalogFile,
    revision: &'a str,
    prints: &FingerprintIndex,
    id: &str,
    limit: usize,
) -> Result<SetSimilar<'a>> {
    let set = c.sets.get(id).ok_or_else(|| missing(id))?;
    let mut result = SetSimilar {
        revision,
        ready: prints.ready,
        items: Vec::new(),
    };
    if limit == 0 {
        return Ok(result);
    }
    let mut checked_folders: HashMap<&str, Option<&str>> = HashMap::new();
    for p in &set.members {
        let dir = parent(p);
        if dir.is_empty() || checked_folders.contains_key(dir) {
            continue;
        }
        let hit = is_subject_folder(&i.repo, dir).then_some(p.as_str());
        checked_folders.insert(dir, hit);
    }
    let has_subject_folders = checked_folders.values().any(Option::is_some);
    let members: Vec<_> = set
        .members
        .iter()
        .filter_map(|p| prints.hashes.get(p.as_str()).map(|&fp| (p.as_str(), fp)))
        .collect();
    if !has_subject_folders && members.is_empty() {
        return Ok(result);
    }
    let owners = super::ownership(c);
    let mut hits: Vec<_> = i
        .repo
        .files
        .iter()
        .filter_map(|f| {
            if f.noise || !f.kind.media() || owners.contains_key(f.path.as_ref()) {
                return None;
            }
            if let Some(&Some(member)) = checked_folders.get(parent(&f.path)) {
                let distance = prints
                    .hashes
                    .get(f.path.as_ref())
                    .zip(prints.hashes.get(member))
                    .map(|(a, b)| a.distance(*b));
                return Some((0u8, distance, f, member, SimilarSource::SameFolder));
            }
            let &fp = prints.hashes.get(f.path.as_ref())?;
            let (distance, member) = members
                .iter()
                .map(|&(p, m)| (fp.distance(m), p))
                .min_by_key(|&(d, _)| d)?;
            (distance <= MAX_DISTANCE).then_some((1u8, Some(distance), f, member, SimilarSource::Visual))
        })
        .collect();
    let order = |a: &(u8, Option<u32>, &crate::scan::FileEntry, &str, SimilarSource),
                 b: &(u8, Option<u32>, &crate::scan::FileEntry, &str, SimilarSource)| {
        a.0.cmp(&b.0).then_with(|| {
            if a.0 == 0 {
                a.2.path.cmp(&b.2.path)
            } else {
                a.1.cmp(&b.1).then_with(|| a.2.path.cmp(&b.2.path))
            }
        })
    };
    let limit = limit.min(500);
    if hits.len() > limit {
        hits.select_nth_unstable_by(limit, order);
        hits.truncate(limit);
    }
    hits.sort_unstable_by(order);
    result.items = hits
        .into_iter()
        .map(|(_, distance, f, member, source)| SimilarItem {
            item: assets::item(i, h, c, f, None, None),
            source,
            distance,
            member,
        })
        .collect();
    Ok(result)
}

pub fn folder_preview<'a>(
    i: &'a Index,
    h: &'a HygieneView,
    c: &'a CatalogFile,
    revision: &'a str,
    path: &str,
) -> Result<FolderSetPreview<'a>> {
    let file = i.repo
        .file(path)
        .filter(|f| f.kind.media())
        .ok_or_else(|| missing(path))?;
    let folder = parent(&file.path);
    let subject_folder = !folder.is_empty() && is_subject_folder(&i.repo, folder);
    let suggested_title = if folder.is_empty() {
        String::new()
    } else {
        name(folder).to_owned()
    };
    let owners = super::ownership(c);
    let mut items: Vec<_> = i
        .repo
        .files
        .iter()
        .filter(|f| {
            !f.noise
                && f.kind.media()
                && parent(&f.path) == folder
                && !owners.contains_key(f.path.as_ref())
        })
        .collect();
    items.sort_unstable_by(|a, b| a.path.cmp(&b.path));
    Ok(FolderSetPreview {
        revision,
        folder,
        suggested_title,
        subject_folder,
        items: items
            .into_iter()
            .map(|f| assets::item(i, h, c, f, None, None))
            .collect(),
    })
}
