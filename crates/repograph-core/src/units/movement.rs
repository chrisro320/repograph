use super::{group_index, manifest_edit};
use crate::{
    api::CatalogFile,
    catalog::CatalogStore,
    error::{DomainError, conflict, invalid, missing},
    identity::Identity,
    index::Index,
    paths::{below, name, normalize, parent},
    scan::ContentHash,
};
use anyhow::{Context, Result, ensure};
use rustix::{
    fs::{AtFlags, CWD, Dir, FileType, Mode, OFlags, RenameFlags, ResolveFlags, fstat, mkdirat, openat, openat2, renameat_with, statat},
    io::Errno,
};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, btree_map::Entry},
    ffi::OsStr,
    fs::File,
    io::Read,
    ops::Bound::{Excluded, Included},
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UnitMoveInput {
    #[serde(rename = "type")]
    ty: String,
    id: String,
    group: String,
}

pub(crate) struct UnitMove {
    root: PathBuf,
    from: String,
    to: String,
    manifest: String,
    manifest_identity: Identity,
    // A location-only move keeps the original file; journal its digest, not two copies of its bytes.
    rewrite: Option<(Vec<u8>, Vec<u8>)>,
    inode: (u64, u64),
    nested_manifests: Vec<String>,
}

pub(crate) struct MovedUnit {
    edit: UnitMove,
    members: [u8; 32],
}
impl MovedUnit {
    pub(crate) fn undo(&self, catalog: impl FnOnce() -> Result<()>) -> Result<()> {
        self.edit.transaction(Some(&self.members), catalog).map(|_| ())
    }
}

fn flags() -> OFlags { OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC }
fn changed() -> anyhow::Error { conflict("單元的位置或內容已變更，未覆寫") }
fn path_error(e: Errno, p: &str) -> anyhow::Error {
    match e {
        Errno::LOOP | Errno::XDEV | Errno::NOTDIR => DomainError::BadPath(p.into()).into(),
        Errno::NOENT => changed(),
        _ => std::io::Error::from(e).into(),
    }
}
fn root_dir(path: &Path) -> Result<File> {
    Ok(openat2(CWD, path, flags(), Mode::empty(), ResolveFlags::NO_SYMLINKS)?.into())
}
/// Pin each directory before creating/opening its child. Never use a previously checked pathname to write.
fn directory(root: &File, path: &str, create: bool) -> Result<File> {
    let mut dir = root.try_clone()?;
    for part in path.split('/').filter(|p| !p.is_empty()) {
        let open = || openat(&dir, part, flags(), Mode::empty());
        let next = match open() {
            Err(Errno::NOENT) if create => {
                match mkdirat(&dir, part, Mode::from_raw_mode(0o755)) {
                    Ok(()) | Err(Errno::EXIST) => (),
                    Err(e) => return Err(path_error(e, path)),
                }
                open()
            }
            result => result,
        };
        dir = next.map_err(|e| path_error(e, path))?.into();
    }
    Ok(dir)
}
fn manifest_file(dir: &File, name: &str) -> Result<File> {
    let file = File::from(openat(dir, name, OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC, Mode::empty())
        .map_err(|e| path_error(e, name))?);
    ensure!(file.metadata()?.is_file(), changed());
    Ok(file)
}
fn expect_manifest(dir: &File, name: &str, expected: &[u8]) -> Result<std::fs::Permissions> {
    let mut f = manifest_file(dir, name)?;
    let meta = f.metadata()?;
    ensure!(meta.len() == expected.len() as u64, changed());
    let mut buf = [0; 8192];
    for chunk in expected.chunks(buf.len()) {
        let buf = &mut buf[..chunk.len()];
        f.read_exact(buf).map_err(|_| changed())?;
        ensure!(buf == chunk, changed());
    }
    Ok(meta.permissions())
}

/// Names and content versions, without opening media or following symlinks. Ignore directory
/// timestamps (our own renames change them) and the manifest inode (our own atomic edits replace it).
fn fingerprint(dir: &File, manifest: &str, mode: u32, preserved: Option<&mut File>, nested: &[String]) -> Result<[u8; 32]> {
    fn walk(dir: &File, skip: Option<&[u8]>, nested: &[String], digest: &mut Sha256) -> Result<()> {
        let stat = fstat(dir)?;
        digest.update(stat.st_dev.to_le_bytes());
        digest.update(stat.st_ino.to_le_bytes());
        digest.update(stat.st_mode.to_le_bytes());
        let mut names = Vec::new();
        for entry in Dir::read_from(dir)? {
            let entry = entry?;
            let n = entry.file_name();
            if !matches!(n.to_bytes(), b"." | b"..") && Some(n.to_bytes()) != skip {
                names.push(n.to_owned());
            }
        }
        names.sort_unstable();
        digest.update(names.len().to_le_bytes());
        for n in names {
            let s = statat(dir, &*n, AtFlags::SYMLINK_NOFOLLOW)?;
            digest.update(n.to_bytes_with_nul());
            let kind = FileType::from_raw_mode(s.st_mode);
            if kind == FileType::Directory {
                walk(&openat(dir, &*n, flags(), Mode::empty())?.into(), None, nested, digest)?;
            } else if kind == FileType::RegularFile && nested.iter().any(|name| name.as_bytes() == n.to_bytes()) {
                // Undoing a nested unit's edit restores its bytes, not its old manifest inode.
                digest.update(s.st_mode.to_le_bytes());
                digest.update(s.st_size.to_le_bytes());
                let mut f = manifest_file(dir, n.to_str()?)?;
                std::io::copy(&mut f, digest)?;
            } else {
                digest.update(s.st_mode.to_le_bytes());
                digest.update(s.st_dev.to_le_bytes());
                digest.update(s.st_ino.to_le_bytes());
                digest.update(s.st_size.to_le_bytes());
                digest.update(s.st_ctime.to_le_bytes());
                digest.update(s.st_ctime_nsec.to_le_bytes());
            }
        }
        Ok(())
    }
    let mut digest = Sha256::new();
    digest.update(mode.to_le_bytes());
    if let Some(f) = preserved {
        digest.update(f.metadata()?.len().to_le_bytes());
        std::io::copy(f, &mut digest)?;
    }
    walk(dir, Some(manifest.as_bytes()), nested, &mut digest)?;
    Ok(digest.finalize().into())
}
fn rename(src: &File, dst: &File, name: &str) -> Result<()> {
    renameat_with(src, name, dst, name, RenameFlags::NOREPLACE).map_err(|e| match e {
        Errno::EXIST | Errno::NOTEMPTY => conflict(format!("目的地已有同名項目：{name}")),
        _ => path_error(e, name),
    })
}
fn same_dir(parent: &File, name: &str, dir: &File) -> Result<()> {
    let a = statat(parent, name, AtFlags::SYMLINK_NOFOLLOW)?;
    let b = fstat(dir)?;
    ensure!((a.st_dev, a.st_ino) == (b.st_dev, b.st_ino), changed());
    Ok(())
}

impl UnitMove {
    pub(crate) fn prepare(index: &Index, input: &UnitMoveInput, catalog_path: &Path) -> Result<(String, Option<Self>)> {
        let repo = &index.repo;
        let src = input.id.as_str();
        if src.is_empty() || normalize(src)? != src {
            return Err(DomainError::BadPath(src.into()).into());
        }
        let u = index.units.0.iter().find(|u| u.identity.unit.ty == input.ty && u.identity.unit.id == src)
            .ok_or_else(|| missing("找不到這個單元"))?;
        let ty = &repo.settings.config.units[u.ty];
        let (target, rule) = ty.groups.iter().enumerate().find(|(_, g)| g.id == input.group)
            .and_then(|(n, g)| Some((n, g.on_enter.as_ref()?))).ok_or_else(|| invalid("這一組未設定搬移規則"))?;
        if target == u.group { return Ok((src.into(), None)); }
        let parent_dir = rule.move_to.as_deref().unwrap_or_else(|| parent(src));
        let dst = if parent_dir.is_empty() { name(src).into() } else { format!("{parent_dir}/{}", name(src)) };
        for p in [src, dst.as_str()] {
            let directory = repo.root.join(p);
            if repo.settings.is_metadata(p) || repo.settings.config.scan.excluded(p) || below(parent_dir, src)
                || catalog_path.starts_with(&directory)
                || repo.settings.path.as_ref().is_some_and(|cfg| cfg.starts_with(&directory)) {
                return Err(DomainError::BadPath(p.into()).into());
            }
        }
        ensure!(ty.roots.iter().any(|g| g.is_match(&dst)) && group_index(ty, &dst,
            rule.set_status.as_deref().or(u.identity.status.as_deref())) == target, invalid("設定的進入規則無法將單元歸入目的群組"));
        let root = root_dir(&repo.root)?;
        let dir = directory(&root, src, false)?;
        let mut f = manifest_file(&dir, &ty.manifest)?;
        let indexed = repo.file(&u.manifest).expect("indexed unit manifest");
        ensure!(Identity::of(&f.metadata()?) == indexed.identity, changed());
        let rewrite = if rule.set_status.is_some() || rule.set_checkbox.is_some() {
            let mut before = Vec::with_capacity(indexed.size as usize);
            f.read_to_end(&mut before)?;
            ensure!(Identity::of(&f.metadata()?) == indexed.identity, changed());
            manifest_edit::rewrite(&before, ty.status.as_deref(), rule)?.map(|after| (before, after))
        } else {
            None
        };
        let stat = fstat(&dir)?;
        let mut nested_manifests = Vec::new();
        for child in &index.units.0 {
            let id = &child.identity.unit.id;
            if id != src && below(id, src) {
                let filename = &repo.settings.config.units[child.ty].manifest;
                if !nested_manifests.contains(filename) {
                    nested_manifests.push(filename.clone());
                }
            }
        }
        let edit = Self {
            root: repo.root.clone(),
            from: src.into(),
            to: dst.clone(),
            manifest: ty.manifest.clone(),
            manifest_identity: indexed.identity,
            rewrite,
            inode: (stat.st_dev, stat.st_ino),
            nested_manifests,
        };
        Ok((dst, Some(edit)))
    }

    pub(crate) fn commit(self, catalog: impl FnOnce() -> Result<()>) -> Result<MovedUnit> {
        let members = self.transaction(None, catalog)?;
        Ok(MovedUnit { edit: self, members })
    }

    /// The catalog is prepared in memory before this call. Roll back the file operation if its publish fails.
    fn transaction(&self, expected: Option<&[u8; 32]>, catalog: impl FnOnce() -> Result<()>) -> Result<[u8; 32]> {
        let undo = expected.is_some();
        let (from, to) = if undo { (&self.to, &self.from) } else { (&self.from, &self.to) };
        let rewrite = self.rewrite.as_ref().map(|(original, edited)| {
            if undo { (edited, original) } else { (original, edited) }
        });
        let name = name(from);
        let open = || -> Result<_> {
            let root = root_dir(&self.root)?;
            let src = directory(&root, parent(from), false)?;
            let unit = directory(&src, name, false)?;
            let stat = fstat(&unit)?;
            ensure!((stat.st_dev, stat.st_ino) == self.inode, changed());
            let mut manifest = manifest_file(&unit, &self.manifest)?;
            let meta = manifest.metadata()?;
            ensure!(undo || Identity::of(&meta) == self.manifest_identity, changed());
            let preserved = rewrite.is_none().then_some(&mut manifest);
            let members = fingerprint(&unit, &self.manifest, meta.mode(), preserved, &self.nested_manifests)?;
            ensure!(expected.is_none_or(|sig| sig == &members), changed());
            let permissions = if let Some((before, _)) = rewrite {
                expect_manifest(&unit, &self.manifest, before)?
            } else {
                meta.permissions()
            };
            let dst = (from != to).then(|| directory(&root, parent(to), !undo)).transpose()?;
            Ok((src, unit, permissions, dst, members))
        };
        let (src, unit, permissions, dst, members) = open().map_err(|e| if undo { changed() } else { e })?;
        if let Some(dst) = &dst { rename(&src, dst, name)?; }
        let mut installing_manifest = false;
        let commit = || -> Result<()> {
            same_dir(dst.as_ref().unwrap_or(&src), name, &unit)?;
            if let Some((_, after)) = rewrite {
                installing_manifest = true;
                CatalogStore::install(&unit, OsStr::new(&self.manifest), after, true, Some(permissions.clone()))?;
            }
            catalog()
        };
        if let Err(e) = commit() {
            let rollback = || -> Result<()> {
                if installing_manifest && let Some((before, after)) = rewrite
                    && expect_manifest(&unit, &self.manifest, before).is_err() {
                    expect_manifest(&unit, &self.manifest, after)?;
                    CatalogStore::install(&unit, OsStr::new(&self.manifest), before, true, Some(permissions))?;
                }
                if let Some(dst) = &dst { rename(dst, &src, name)?; }
                Ok(())
            };
            rollback().with_context(|| format!("搬移失敗（{e:#}），無法安全還原"))?;
            return Err(e);
        }
        Ok(members)
    }

    /// The rename is known, even for a changed manifest or two byte-identical members.
    /// Carry existing records now so the rescan doesn't turn this same move into an external catalog write.
    pub(crate) fn edit_catalog(&self, c: &mut CatalogFile) -> Result<bool> {
        let mut changed = false;
        if self.from != self.to {
            let prefix = format!("{}/", self.from);
            // All descendants lie in [path + '/', path + '0'); don't walk unrelated catalog keys.
            let upper = format!("{}0", self.from);
            let dest = |path: &str| path.strip_prefix(&prefix).map(|s| format!("{}/{s}", self.to));
            fn rekey<T>(m: &mut BTreeMap<String, T>, prefix: &String, upper: &String, to: &str) -> Result<bool> {
                let rows: Vec<_> = m.extract_if((Included(prefix), Excluded(upper)), |_, _| true).collect();
                let changed = !rows.is_empty();
                for (key, value) in rows {
                    let new = format!("{to}/{}", &key[prefix.len()..]);
                    match m.entry(new) {
                        Entry::Vacant(e) => { e.insert(value); }
                        Entry::Occupied(e) => return Err(conflict(format!("目的地已有清冊紀錄：{}", e.key()))),
                    }
                }
                Ok(changed)
            }
            changed |= rekey(&mut c.docs, &prefix, &upper, &self.to)?;
            changed |= rekey(&mut c.assets, &prefix, &upper, &self.to)?;
            for set in c.sets.values_mut() {
                for member in &mut set.members {
                    if let Some(new) = dest(member) {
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
            for planned in &mut c.planned {
                if let Some(new) = dest(&planned.target_path) { planned.target_path = new; changed = true; }
            }
        }
        if let Some((_, bytes)) = &self.rewrite
            && let Some(m) = c.docs.get_mut(&format!("{}/{}", self.to, self.manifest)) {
            let hash = Some(ContentHash::of(bytes));
            changed |= m.sha256 != hash;
            m.sha256 = hash;
        }
        Ok(changed)
    }
}
