use super::{disk::{self, Dir}, journal, protection, sidecars, store};
use crate::{
    api::*, catalog::CatalogStore, config::{Resolver, Settings}, error::{conflict, invalid}, index::Index,
    paths::{collision_key, name}, platform_fs::single_link, refs::{deps::managed, index::RefIndex},
    scan::{ContentHash, FileEntry, Repo},
};
use anyhow::Result;
use serde::Deserialize;
use std::{collections::HashSet, time::SystemTime};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DeduplicateInput {
    pub hash: String,
    pub keep: String,
    pub paths: Vec<String>,
}

fn scan(indexed: &Repo, catalog: &CatalogStore, previous: Option<&Repo>) -> Result<Repo> {
    let old = &indexed.settings;
    let external = old.path.as_deref().filter(|_| old.source == ConfigSource::External);
    let settings = Settings::load(&indexed.root, external)?.with_catalog(&indexed.root, Some(&catalog.path))?;
    if old.path != settings.path || !old.same_scan_as(&settings) {
        return Err(conflict(crate::tr!("catalog.config_changed")));
    }
    Repo::scan_with_previous(indexed.root.clone(), settings, previous)
}

fn referenced(refs: &RefIndex, path: &str) -> bool {
    refs.exact(path).next().is_some() || refs.via_dir(path) != 0
}

fn reserved(catalog: &CatalogFile, repo: &Repo, path: &str) -> bool {
    let config = &repo.settings.config;
    matches!(name(path), "repograph.toml" | ".gitignore" | ".gitattributes" | ".gitmodules" | ".ignore")
        || repo.settings.path.as_ref().is_some_and(|p| *p == repo.root.join(path))
        || repo.settings.is_unit_manifest(path)
        || config.project.key_docs.iter().any(|p| p == path)
        || config.taxonomy.guide.as_deref() == Some(path)
        || catalog.docs.contains_key(path)
        || catalog.docs.values().any(|doc| doc.replaced_by.as_deref() == Some(path))
        || catalog.planned.iter().any(|p| p.target_path == path)
        || catalog.sets.values().any(|s| s.info.state == SetState::Confirmed && s.members.iter().any(|p| p == path))
}

fn has_sidecar(repo: &Repo, path: &str) -> bool {
    let exists = |p: &str| !matches!(std::fs::symlink_metadata(repo.root.join(p)), Err(e) if e.kind() == std::io::ErrorKind::NotFound);
    let config = &repo.settings.config;
    sidecars::names(&config.cleanup.sidecars, path).any(|p| exists(&p))
        || config.references.resolvers.iter().any(|rule| match rule {
            Resolver::SidecarKey { sidecar, .. } => {
                let suffix = &sidecar["{path}".len()..];
                path.strip_suffix(suffix).is_some_and(exists) || exists(&format!("{path}{suffix}"))
            }
            _ => false,
        })
}

fn verify<'a>(
    indexed: &Repo, repo: &'a Repo, catalog: &CatalogFile, path: &str, hash: ContentHash,
) -> Result<&'a FileEntry, SkipReason> {
    let file = repo.file(path).ok_or(SkipReason::Missing)?;
    let old = indexed.file(path).ok_or(SkipReason::Changed)?;
    if old.identity != file.identity {
        return Err(SkipReason::Changed);
    }
    if !managed(indexed, old) || !managed(repo, file) || file.size == 0
        || catalog.assets.get(path).is_some_and(|m| m.cleanup.is_some())
        || disk::ordinary(&repo.root, &repo.settings, path).is_err()
    {
        return Err(SkipReason::Protected);
    }
    if repo.hash(file) != Some(hash) {
        return Err(SkipReason::Changed);
    }
    Ok(file)
}

pub fn deduplicate(
    index: &Index,
    catalog: &CatalogStore,
    input: DeduplicateInput,
    validate_extractors: impl Fn(&Repo) -> Result<()>,
) -> Result<CleanupApplyResult> {
    let DeduplicateInput { hash, keep, paths } = input;
    let changed = || conflict(crate::tr!("cleanup.file_changed", path = keep));
    let mut digest = [0; 32];
    hex::decode_to_slice(&hash, &mut digest).map_err(|_| invalid(crate::tr!("cleanup.operation_incomplete")))?;
    let digest = ContentHash(digest);
    let mut seen = HashSet::new();
    for path in std::iter::once(&keep).chain(&paths) {
        disk::original(path)?;
        if path.chars().any(char::is_control)
            || path.split('/').any(|p| p.eq_ignore_ascii_case(".git") || p.eq_ignore_ascii_case(".repograph"))
        {
            return Err(invalid(crate::tr!("cleanup.unsafe_relative", path = path)));
        }
        if !seen.insert(collision_key(path)) && path != &keep {
            return Err(invalid(crate::tr!("cleanup.operation_conflict", path = path)));
        }
    }
    if seen.len() < 2 {
        return Err(invalid(crate::tr!("cleanup.no_operations")));
    }
    let root = &index.repo.root;
    store::write(root, catalog, |trash, c, audit, _| {
        let repo = scan(&index.repo, catalog, None)?;
        validate_extractors(&repo)?;
        let keeper = verify(&index.repo, &repo, c, &keep, digest).map_err(|_| changed())?;
        let mut paired = HashSet::new();
        let mut aliases = HashSet::new();
        let mut inodes = HashSet::new();
        for file in &repo.files {
            if !inodes.insert(file.identity.inode) {
                aliases.insert(file.identity.inode);
            }
            for side in sidecars::indexed(&repo, &file.path) {
                paired.insert(side.path.as_ref());
            }
        }
        if paired.contains(keep.as_str()) {
            return Err(changed());
        }
        let refs = RefIndex::scan_cached(&repo)?;
        let mut out = CleanupApplyResult::default();
        let mut items = Vec::new();
        for path in paths.into_iter().filter(|p| *p != keep) {
            let file = match verify(&index.repo, &repo, c, &path, digest) {
                Ok(file) => file,
                Err(reason) => {
                    out.skipped.push(CleanupSkip { path, reason });
                    continue;
                }
            };
            let meta = c.assets.get(&path);
            let source = repo.open(&path)?;
            if aliases.contains(&file.identity.inode) || !single_link(&source)? || source.metadata()?.permissions().readonly()
                || paired.contains(path.as_str()) || has_sidecar(&repo, &path)
                || reserved(c, &repo, &path) || index.repo.file(&path).is_some_and(|old| old.unit.is_some())
                || referenced(&refs, &path) || referenced(&index.refs, &path)
                || meta.is_some_and(|m| m.status == EffectiveStatus::Status(AssetStatus::Approved)
                    || m.sha256.is_some_and(|saved| saved != digest))
                || !protection::reasons(&repo, &refs, file, meta, None, || Some(digest)).is_empty()
            {
                out.skipped.push(CleanupSkip { path, reason: SkipReason::Protected });
                continue;
            }
            items.push(TrashItem {
                path, size: file.size, sha256: hash.clone(), git: file.git,
                sidecars: vec![], acknowledged_reasons: vec![],
            });
        }
        if items.is_empty() {
            return Ok(out);
        }
        let originals = Dir::at(root)?;
        let batch = TrashBatch {
            id: store::new_id(), created_at: timestamp(SystemTime::now()),
            reason: crate::tr!("cleanup.duplicate_files").into(),
            bytes: items.iter().map(|i| i.size).sum(), items, restored: vec![],
        };
        validate_extractors(&repo)?;
        if !repo.unchanged(keeper) {
            return Err(changed());
        }
        out.batch = Some(journal::execute(trash, batch, audit, |tx, files, batch| {
            let mut moved = HashSet::new();
            for item in &batch.items {
                let path = &item.path;
                let version = repo.file(path).ok_or_else(changed)?.identity;
                tx.move_one(originals.end(path, false)?, files.end(path, true)?, version)?;
                moved.insert(path.as_str());
            }
            validate_extractors(&repo)?;
            let after = scan(&index.repo, catalog, Some(&repo))?;
            let version = |f: &FileEntry| (f.path.clone(), f.identity);
            let remaining = repo.files.iter().filter(|f| !moved.contains(f.path.as_ref())).map(version);
            if remaining.ne(after.files.iter().map(version)) {
                return Err(conflict(crate::tr!("drift.reference_changed")));
            }
            disk::ordinary(root, &repo.settings, &keep)?;
            if !repo.unchanged(keeper) {
                return Err(changed());
            }
            Ok(())
        })?);
        Ok(out)
    })
}
