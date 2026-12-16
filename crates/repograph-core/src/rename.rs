use crate::{
    api::{CatalogFile, RenameAssetInput, RenameAssetResult},
    cleanup::{disk, sidecars},
    error::{conflict, invalid, missing},
    identity::Identity,
    index::Index,
    paths::{collision_key, name, normalize, parent, windows_component_valid},
    platform_fs::{AtFlags, Errno, Mode, OFlags, RenameFlags, open_root, openat, renameat_with, statat},
};
use anyhow::{Context, Result, ensure};
use std::{collections::{BTreeMap, BTreeSet}, fs::File, path::{Path, PathBuf}};

mod import;
pub use import::AssetImports;

struct Move {
    from: String,
    to: String,
    identity: Identity,
}

pub(crate) struct AssetRename {
    root: PathBuf,
    moves: Vec<Move>,
    _imports: Option<AssetImports>,
}

pub(crate) struct RenamedAsset {
    edit: AssetRename,
    identities: Vec<Identity>,
}
pub(crate) type RestoredFile = (String, Identity, Identity);

fn changed() -> anyhow::Error { conflict(crate::tr!("rename.changed")) }
fn exists(path: &str) -> anyhow::Error { conflict(crate::tr!("rename.destination_exists", path = path)) }
fn directory(root: &File, path: &str) -> Result<Option<File>> {
    let mut dir = root.try_clone()?;
    for part in path.split('/').filter(|part| !part.is_empty()) {
        match openat(&dir, part, OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC, Mode::empty()) {
            Ok(next) => dir = next.into(),
            Err(Errno::NOENT) => return Ok(None),
            Err(Errno::LOOP | Errno::NOTDIR) => return Err(crate::error::DomainError::BadPath(path.into()).into()),
            Err(error) => return Err(std::io::Error::from(error).into()),
        }
    }
    Ok(Some(dir))
}
fn present(root: &File, path: &str) -> Result<bool> {
    let Some(dir) = directory(root, parent(path))? else { return Ok(false) };
    match statat(&dir, name(path), AtFlags::SYMLINK_NOFOLLOW) {
        Ok(_) => Ok(true),
        Err(Errno::NOENT) => Ok(false),
        Err(error) => Err(std::io::Error::from(error).into()),
    }
}
fn opened(root: &File, path: &str) -> Result<File> {
    let dir = directory(root, parent(path))?.ok_or_else(changed)?;
    let file = File::from(openat(&dir, name(path), OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC, Mode::empty()).map_err(|_| changed())?);
    ensure!(file.metadata()?.is_file(), changed());
    Ok(file)
}
fn move_one(root: &File, from: &str, to: &str) -> Result<()> {
    let src = directory(root, parent(from))?.ok_or_else(changed)?;
    let dst = directory(root, parent(to))?.ok_or_else(changed)?;
    renameat_with(&src, name(from), &dst, name(to), RenameFlags::NOREPLACE).map_err(|error| match error {
        Errno::EXIST | Errno::NOTEMPTY => exists(to),
        Errno::NOENT => changed(),
        _ => std::io::Error::from(error).into(),
    })
}
fn valid_name(value: &str) -> bool {
    !value.trim().is_empty() && !value.contains(['/', '\\']) && !value.contains("..")
        && !value.chars().any(char::is_control) && windows_component_valid(value)
}
fn rekey<T>(map: &mut BTreeMap<String, T>, from: &str, to: &str) -> Result<bool> {
    if map.keys().any(|key| key != from && collision_key(key) == collision_key(to)) {
        return Err(exists(to));
    }
    let Some(value) = map.remove(from) else { return Ok(false); };
    map.insert(to.into(), value);
    Ok(true)
}
impl AssetRename {
    pub(crate) fn prepare(index: &Index, input: &RenameAssetInput) -> Result<(RenameAssetResult, Option<Self>)> {
        let repo = &index.repo;
        let from = input.path.as_str();
        if from.is_empty() || normalize(from)? != from { return Err(invalid(crate::tr!("rename.invalid_path"))); }
        if !valid_name(&input.name) { return Err(invalid(crate::tr!("rename.invalid_name"))); }
        let file = repo.file(from).filter(|file| file.kind.media()).ok_or_else(|| missing(crate::tr!("rename.missing")))?;
        disk::ordinary(&repo.root, &repo.settings, from)?;
        let extension = Path::new(name(from)).extension().and_then(|ext| ext.to_str());
        let filename = match extension {
            Some(ext) => format!("{}.{}", input.name, ext),
            None => input.name.clone(),
        };
        if !valid_name(&filename) { return Err(invalid(crate::tr!("rename.invalid_name"))); }
        let to = if parent(from).is_empty() { filename } else { format!("{}/{}", parent(from), filename) };
        let broken_refs = index.refs.hard(from);
        let result = RenameAssetResult { path: to.clone(), broken_refs };
        if from == to { return Ok((result, None)); }
        let root = open_root(&repo.root)?;
        let original = opened(&root, from)?;
        ensure!(Identity::file(&original)? == file.identity, changed());
        let mut pairs = vec![(from.to_owned(), to.clone(), file.identity)];
        let mut destinations = BTreeSet::new();
        destinations.insert(collision_key(&to).into_owned());
        let mut sources = BTreeSet::new();
        sources.insert(collision_key(from).into_owned());
        let mut sidecar_pairs = Vec::new();
        for template in &repo.settings.config.cleanup.sidecars {
            let templates = std::slice::from_ref(template);
            let old = sidecars::names(templates, from).next();
            let new = sidecars::names(templates, &to).next();
            if let (Some(old), Some(new)) = (old, new) {
                if old == new { continue; }
                if !destinations.insert(collision_key(&new).into_owned()) {
                    if sidecar_pairs.iter().any(|(a, b): &(String, String)| a == &old && b == &new) { continue; }
                    return Err(exists(&new));
                }
                sidecar_pairs.push((old, new));
            }
        }
        for (old, new) in &sidecar_pairs {
            if !sources.insert(collision_key(old).into_owned()) || sources.contains(&collision_key(new).into_owned()) {
                return Err(exists(new));
            }
        }
        if destinations.iter().any(|path| sources.contains(path)) { return Err(exists(&to)); }
        for destination in std::iter::once(&to).chain(sidecar_pairs.iter().map(|(_, new)| new)) {
            if present(&root, destination)? { return Err(exists(destination)); }
            disk::ordinary(&repo.root, &repo.settings, destination)?;
        }
        for (old, new) in sidecar_pairs {
            disk::ordinary(&repo.root, &repo.settings, &old)?;
            if !present(&root, &old)? { continue; }
            let file = opened(&root, &old)?;
            pairs.push((old, new, Identity::file(&file)?));
        }
        Ok((result, Some(Self {
            root: repo.root.clone(),
            moves: pairs.into_iter().map(|(from, to, identity)| Move { from, to, identity }).collect(),
            _imports: None,
        })))
    }

    pub(crate) fn edit_catalog(&self, catalog: &mut CatalogFile) -> Result<bool> {
        let mut changed = false;
        for movement in &self.moves {
            if catalog.sets.values().any(|set| set.members.iter().any(|member| collision_key(member) == collision_key(&movement.to))) {
                return Err(exists(&movement.to));
            }
            changed |= rekey(&mut catalog.assets, &movement.from, &movement.to)?;
            changed |= rekey(&mut catalog.docs, &movement.from, &movement.to)?;
        }
        changed |= catalog.remap_links(|_, path| self.moves.iter().find(|movement| movement.from == path).map(|movement| movement.to.clone()));
        for planned in &mut catalog.planned {
            if let Some(movement) = self.moves.iter().find(|movement| movement.from == planned.target_path) {
                planned.target_path.clone_from(&movement.to);
                changed = true;
            }
        }
        Ok(changed)
    }

    pub(crate) fn commit(self, catalog: impl FnOnce() -> Result<()>) -> Result<RenamedAsset> {
        let identities = self.transaction(None, catalog)?;
        Ok(RenamedAsset { edit: self, identities })
    }

    fn transaction(&self, mut expected: Option<&mut Vec<Identity>>, catalog: impl FnOnce() -> Result<()>) -> Result<Vec<Identity>> {
        let root = open_root(&self.root)?;
        let undo = expected.is_some();
        let validate = || -> Result<()> {
            for (n, movement) in self.moves.iter().enumerate() {
                let (from, to) = if undo { (&movement.to, &movement.from) } else { (&movement.from, &movement.to) };
                ensure!(Identity::file(&opened(&root, from)?)? == expected.as_ref().map_or(movement.identity, |identities| identities[n]), changed());
                if present(&root, to)? { return Err(exists(to)); }
            }
            Ok(())
        };
        validate().map_err(|error| if undo { changed() } else { error })?;
        let mut completed = 0;
        let operation = || -> Result<Vec<Identity>> {
            for movement in &self.moves {
                let (from, to) = if undo { (&movement.to, &movement.from) } else { (&movement.from, &movement.to) };
                move_one(&root, from, to)?;
                completed += 1;
            }
            let identities = self.moves.iter().map(|movement| {
                let path = if undo { &movement.from } else { &movement.to };
                Identity::file(&opened(&root, path)?).map_err(Into::into)
            }).collect::<Result<Vec<_>>>()?;
            catalog()?;
            Ok(identities)
        };
        match operation() {
            Ok(identities) => Ok(identities),
            Err(error) => {
                for (n, movement) in self.moves[..completed].iter().enumerate().rev() {
                    let (from, to) = if undo { (&movement.from, &movement.to) } else { (&movement.to, &movement.from) };
                    move_one(&root, from, to).with_context(|| crate::tr!("rename.rollback_failed", error = format!("{error:#}")))?;
                    if let Some(identities) = expected.as_mut() {
                        identities[n] = Identity::file(&opened(&root, to)?)?;
                    }
                }
                Err(error)
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn edit(root: &Path) -> AssetRename {
        let moves = [("one.png", "two.png"), ("one.png.import", "two.png.import")].into_iter().map(|(from, to)| {
            Move { from: from.into(), to: to.into(), identity: Identity::path(&root.join(from)).unwrap() }
        }).collect();
        AssetRename { root: root.into(), moves, _imports: None }
    }

    #[test]
    fn catalog_failure_rolls_back_every_file_and_failed_undo_can_be_retried() {
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join("one.png"), b"asset").unwrap();
        fs::write(root.path().join("one.png.import"), b"sidecar").unwrap();
        assert!(edit(root.path()).commit(|| Err(anyhow::anyhow!("failed write"))).is_err());
        assert_eq!(fs::read(root.path().join("one.png")).unwrap(), b"asset");
        assert_eq!(fs::read(root.path().join("one.png.import")).unwrap(), b"sidecar");
        assert!(!root.path().join("two.png").exists());
        let mut moved = edit(root.path()).commit(|| Ok(())).unwrap();
        assert!(moved.undo(|| Err(anyhow::anyhow!("failed undo"))).is_err());
        assert_eq!(fs::read(root.path().join("two.png")).unwrap(), b"asset");
        assert_eq!(fs::read(root.path().join("two.png.import")).unwrap(), b"sidecar");
        assert!(!root.path().join("one.png").exists());
        moved.undo(|| Ok(())).unwrap();
        assert_eq!(fs::read(root.path().join("one.png")).unwrap(), b"asset");
        assert_eq!(fs::read(root.path().join("one.png.import")).unwrap(), b"sidecar");
    }
}

impl RenamedAsset {
    pub(crate) fn undo(&mut self, catalog: impl FnOnce() -> Result<()>) -> Result<Vec<RestoredFile>> {
        let restored = self.edit.transaction(Some(&mut self.identities), catalog)?;
        Ok(self.edit.moves.iter().zip(restored).map(|(movement, identity)|
            (movement.from.clone(), movement.identity, identity)).collect())
    }

    pub(crate) fn refresh_restored(&mut self, files: &[RestoredFile]) {
        for (movement, identity) in self.edit.moves.iter().zip(&mut self.identities) {
            if let Some((_, _, restored)) = files.iter().find(|(path, before, _)| path == &movement.to && *before == *identity) {
                *identity = *restored;
            }
        }
    }
}
