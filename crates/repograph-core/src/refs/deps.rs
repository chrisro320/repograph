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
    let guessed = matches!(r.kind, RefKind::Mention | RefKind::Pattern(_)) && super::resolve::templated(&r.raw);
    (!guessed && (r.kind != RefKind::Mention || matches!(source.kind, FileKind::Code | FileKind::Data))).then_some(source)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{config::Settings, refs::index::RefIndex};
    use std::fs;

    #[test]
    fn templated_mentions_point_at_a_prefix_and_are_not_dependencies() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join("packs")).unwrap();
        fs::create_dir_all(dir.path().join("src")).unwrap();
        fs::write(dir.path().join("packs/base.toml"), "name = \"base\"\n").unwrap();
        fs::write(dir.path().join("src/load.ts"), "const a = `packs/${name}.toml`;\nconst b = \"packs/base.toml\";\n").unwrap();
        let root = crate::scan::root(dir.path()).unwrap();
        let settings = Settings::load(&root, None).unwrap();
        let repo = crate::scan::Repo::scan(root, settings).unwrap();
        let refs = RefIndex::scan(&repo).unwrap();
        let rows: Vec<_> = refs.outbound_file("src/load.ts").iter().map(|r| (r.line, r.target.as_deref().map(str::to_owned), dependency(&repo, r).is_some())).collect();
        assert!(rows.contains(&(1, Some("packs".into()), false)), "{rows:?}");
        assert!(rows.contains(&(2, Some("packs/base.toml".into()), true)), "{rows:?}");
    }
}
