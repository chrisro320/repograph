use super::{AssetRename, Move, changed, directory, opened, present, valid_name};
use crate::{
    api::{AssetMeta, CatalogFile, CatalogSource, FileKind, Scope},
    cleanup::disk,
    error::invalid,
    identity::Identity,
    index::Index,
    paths::collision_key,
    platform_fs::{AtFlags, Errno, Mode, OFlags, mkdirat, open_root, openat, unlinkat},
    scan::{ContentHash, private_file},
};
use anyhow::{Result, ensure};
use sha2::{Digest, Sha256};
use std::{collections::HashSet, fs::File, io, path::Path};

const DESTINATION: &str = "Imports";

struct Upload {
    name: String,
    temp: String,
    inode: (u64, u64),
}

pub struct AssetImports {
    root: File,
    files: Vec<Upload>,
}

fn folder(root: &File, name: &str) -> Result<File> {
    match mkdirat(root, name, Mode::from_raw_mode(0o755)) {
        Ok(()) | Err(Errno::EXIST) => (),
        Err(error) => return Err(io::Error::from(error).into()),
    }
    directory(root, name)?.ok_or_else(changed)
}

impl AssetImports {
    pub fn new(root: &Path) -> Result<Self> {
        Ok(Self { root: open_root(root)?, files: Vec::new() })
    }

    pub fn stage(&mut self, name: &str) -> Result<File> {
        ensure!(self.files.len() < 512, invalid(crate::tr!("import.invalid")));
        ensure!(valid_name(name) && !name.starts_with('.'), invalid(crate::tr!("rename.invalid_name")));
        ensure!(FileKind::of(name).media(), invalid(crate::tr!("import.unsupported", name = name)));
        let dir = folder(&self.root, ".repograph")?;
        let temp = format!(".import-{}.tmp", uuid::Uuid::new_v4().simple());
        let file = File::from(openat(&dir, &temp, OFlags::CREATE | OFlags::EXCL | OFlags::WRONLY | OFlags::CLOEXEC,
            Mode::from_raw_mode(0o600)).map_err(io::Error::from)?);
        self.files.push(Upload { name: name.to_owned(), temp, inode: Identity::file(&file)?.inode });
        Ok(file)
    }

    pub(crate) fn prepare(self, index: &Index, catalog: &mut CatalogFile, category: Option<String>) -> Result<(Vec<String>, AssetRename)> {
        ensure!(!self.files.is_empty(), invalid(crate::tr!("import.invalid")));
        let repo = &index.repo;
        let config = &repo.settings.config;
        config.taxonomy.check_category(Scope::Assets, category.as_deref())?;
        let mut used: HashSet<_> = catalog.assets.keys().chain(catalog.docs.keys())
            .chain(catalog.sets.values().flat_map(|s| &s.members))
            .chain(catalog.planned.iter().map(|p| &p.target_path))
            .map(|s| collision_key(s).into_owned()).collect();
        let mut moves = Vec::with_capacity(self.files.len());
        let mut paths = Vec::with_capacity(self.files.len());
        for upload in &self.files {
            let from = format!(".repograph/{}", upload.temp);
            let mut file = opened(&self.root, &from)?;
            let identity = Identity::file(&file)?;
            ensure!(identity.inode == upload.inode, changed());
            ensure!(file.metadata()?.len() != 0 && !private_file(&file)?, invalid(crate::tr!("import.invalid")));
            let (stem, ext) = upload.name.rsplit_once('.').ok_or_else(|| invalid(crate::tr!("rename.invalid_name")))?;
            let mut to = format!("{DESTINATION}/{}", upload.name);
            let mut number = 1;
            while used.contains(collision_key(&to).as_ref()) || present(&self.root, &to)? {
                number += 1;
                to = format!("{DESTINATION}/{stem} ({number}).{ext}");
            }
            disk::ordinary(&repo.root, &repo.settings, &to)?;
            let zone = config.owner(&to).map(|(i, _)| i);
            let ignored = !repo.ignores.included(&to, false) && repo.ignores.ignored(&repo.root.join(&to), false);
            ensure!(!ignored && !repo.settings.noise(&to, false, zone) && config.kind_override(&to).is_none_or(|kind| kind.media()),
                invalid(crate::tr!("import.hidden", path = &to)));
            let mut digest = Sha256::new();
            io::copy(&mut file, &mut digest)?;
            ensure!(Identity::file(&file)? == identity, changed());
            used.insert(collision_key(&to).into_owned());
            catalog.assets.insert(to.clone(), AssetMeta {
                sha256: Some(ContentHash(digest.finalize().into())),
                category: category.clone(), category_source: category.as_ref().map(|_| CatalogSource::Human),
                ..AssetMeta::default()
            });
            paths.push(to.clone());
            moves.push(Move { from, to, identity });
        }
        folder(&self.root, DESTINATION)?;
        Ok((paths, AssetRename { root: repo.root.clone(), moves, _imports: Some(self) }))
    }
}

impl Drop for AssetImports {
    fn drop(&mut self) {
        let Ok(Some(dir)) = directory(&self.root, ".repograph") else { return };
        for upload in &self.files {
            if opened(&dir, &upload.temp).and_then(|file| Ok(Identity::file(&file)?.inode)).is_ok_and(|inode| inode == upload.inode) {
                let _ = unlinkat(&dir, &upload.temp, AtFlags::empty());
            }
        }
    }
}
