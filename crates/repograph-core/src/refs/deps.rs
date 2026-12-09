use super::extracted::Strength;
use crate::{api::{FileKind, Ref, RefKind, TargetType}, scan::{FileEntry, Repo}};

pub fn managed(repo: &Repo, f: &FileEntry) -> bool {
    !f.noise && !f.private_key && !repo.settings.is_metadata(&f.path) && !repo.zone(f.zone).is_some_and(|(_, z)| z.hidden())
}

pub fn dependency<'a>(repo: &'a Repo, r: &Ref) -> Option<&'a FileEntry> {
    dependency_with(repo, r, false, None)
}

pub(crate) fn dependency_with<'a>(repo: &'a Repo, r: &Ref, include_noise: bool, missing_target: Option<&str>) -> Option<&'a FileEntry> {
    let missing = r.target_type == TargetType::Missing && r.target.is_some() && r.target.as_deref() == missing_target;
    if (!missing && (r.broken || !matches!(r.target_type, TargetType::File | TargetType::Dir))) || r.strength == Some(Strength::Informal) {
        return None;
    }
    let target = r.target.as_deref().filter(|t| *t != r.from.as_ref())?;
    if !missing && repo.file(target).is_none() && !repo.dirs.contains_key(target) {
        return None;
    }
    let source = repo.file(&r.from).filter(|f| managed(repo, f) || (include_noise && !f.private_key && !repo.settings.is_metadata(&f.path)))?;
    (r.kind != RefKind::Mention || matches!(source.kind, FileKind::Code | FileKind::Data)).then_some(source)
}
