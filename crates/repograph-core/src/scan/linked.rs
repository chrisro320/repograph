mod store;
use super::{FileEntry, Repo, dimensions, header, private_file, walk::Walk};
use crate::{
    api::{FileKind, Scope}, error::{DomainError, missing}, identity::Identity, kinds::extension,
    media::Format, paths::{below, normalize, parent, parents, relative_path},
    platform_fs::{AtFlags, Dir, FileType, OFlags, name_path, open_beneath, open_root, statat},
};
use anyhow::{Result, ensure};
use serde::Serialize;
use std::{fs::{self, File}, path::{Path, PathBuf}, sync::Arc};
use store::Binding;

#[derive(Serialize)]
pub struct LinkedMedia {
    pub path: String,
    pub target: PathBuf,
    pub enabled: bool,
    #[serde(skip)]
    binding: Binding,
}

fn resolve(root: &Path, path: &str) -> Option<(Binding, File)> {
    let alias = root.join(path);
    let link = fs::symlink_metadata(&alias).ok()?;
    if !link.is_symlink() || path.split('/').any(|s| s.eq_ignore_ascii_case(".repograph")) { return None; }
    open_root(&root.join(parent(path))).ok()?;
    let target = alias.canonicalize().ok()?;
    let unsafe_label = |s: &str| s.chars().any(|c| c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'));
    if relative_path(&target, root).is_some() || relative_path(root, &target).is_some()
        || unsafe_label(target.to_str()?) || unsafe_label(path)
        || target.iter().any(|s| s.eq_ignore_ascii_case(".git") || s.eq_ignore_ascii_case(".repograph"))
    { return None; }
    let dir = open_root(&target).ok()?;
    let directory = Identity::file(&dir).ok()?.inode;
    Some((Binding { target, link_modified: link.modified().ok()?, directory }, dir))
}

impl LinkedMedia {
    fn resolve_current(&self, root: &Path) -> Result<File> {
        resolve(root, &self.path).filter(|(binding, _)| binding == &self.binding)
            .map(|(_, dir)| dir).ok_or_else(|| DomainError::SourceChanged(self.path.clone()).into())
    }

    fn directory(&self, root: &Path) -> Result<File> {
        ensure!(self.enabled && store::allowed(root, &self.path, &self.binding), missing(&self.path));
        self.resolve_current(root).map_err(|_| missing(&self.path))
    }

    pub(super) fn open(&self, root: &Path, entry: &FileEntry) -> Result<File> {
        let relative = entry.path.strip_prefix(&self.path).and_then(|s| s.strip_prefix('/'))
            .ok_or_else(|| missing(&*entry.path))?;
        let dir = self.directory(root)?;
        let file = open_beneath(&dir, Path::new(relative), OFlags::empty()).map_err(|_| missing(&*entry.path))?;
        ensure!(file.metadata()?.is_file() && Identity::file(&file)? == entry.identity && !private_file(&file)?, missing(&*entry.path));
        Ok(file)
    }
}

impl Repo {
    pub fn set_linked_media(&self, path: &str, target: &Path, enabled: bool) -> Result<()> {
        let folder = self.linked_media.iter().find(|link| link.path == path && link.target.as_os_str() == target.as_os_str())
            .ok_or_else(|| DomainError::BadPath(path.into()))?;
        store::set(&self.root, folder, enabled)
    }

    pub fn open_media(&self, path: &str) -> Result<File> {
        if let Some(f) = self.file(path) && let Some(folder) = &f.linked {
            return folder.open(&self.root, f);
        }
        self.open(path)
    }

    pub fn media_present(&self, path: &str) -> Result<bool> {
        if self.file(path).is_some_and(FileEntry::is_linked) {
            return self.open_media(path).map(|_| true);
        }
        Ok(self.disk(path)?.is_file())
    }

    pub fn check_tree_path(&self, path: &str) -> Result<()> {
        if self.dirs.contains_key(path) && let Some(link) = self.linked_media.iter().find(|l| below(path, &l.path)) {
            let root = link.directory(&self.root)?;
            let tail = path[link.path.len()..].trim_start_matches('/');
            open_beneath(&root, Path::new(tail), OFlags::DIRECTORY).map_err(|_| missing(path))?;
            return Ok(());
        }
        self.disk(path).map(drop)
    }
}

impl FileEntry {
    pub fn is_linked(&self) -> bool { self.linked.is_some() }
}

fn media_entry(link: &Arc<LinkedMedia>, dir: &File, name: &str, path: &str) -> Option<FileEntry> {
    let file = open_beneath(dir, Path::new(name), OFlags::empty()).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || private_file(&file).ok()? { return None; }
    let identity = Identity::file(&file).ok()?;
    let mut buf = [0; 512];
    let bytes = header::read(&file, &mut buf, meta.len()).ok()?;
    let ext = extension(path).to_ascii_lowercase();
    let kind = FileKind::of_ext(&ext);
    let format = Format::detect(bytes);
    let recognized = match format {
        Some(f) => f.ext() == ext || matches!((f, ext.as_str()), (Format::Psd, "psb") | (Format::Png, "apng") | (Format::Jpeg, "jpeg") | (Format::Mp4, "m4v")),
        None => kind == FileKind::Image && image::guess_format(bytes).is_ok_and(|f| Some(f) == image::ImageFormat::from_extension(&ext)),
    };
    if !recognized { return None; }
    let size = if format == Some(Format::Psd) {
        if bytes.len() < 26 || !matches!(&bytes[4..6], b"\0\x01" | b"\0\x02") || bytes[6..12] != [0; 6] { return None; }
        let width = u32::from_be_bytes(bytes[18..22].try_into().ok()?) as usize;
        let height = u32::from_be_bytes(bytes[14..18].try_into().ok()?) as usize;
        if width == 0 || height == 0 { return None; }
        Some((width, height))
    } else if kind == FileKind::Image { dimensions::from_file(&file, &ext) } else { None };
    if Identity::file(&file).ok()? != identity { return None; }
    Some(FileEntry {
        path: path.into(), size: meta.len(), identity, sha256: Default::default(), kind,
        git_ignored: false, private_key: false, verify_pem: false, header_ready: true,
        scope: Some(Scope::Assets), mtime: meta.modified().ok()?, width: size.map(|s| s.0), height: size.map(|s| s.1),
        zone: None, ordinal: 0, unit: None, noise: false, git: None, linked: Some(link.clone()),
    })
}

pub(super) fn visit(walk: &Walk<'_>, path: &str) -> bool {
    let Some((binding, root)) = resolve(walk.root, path) else { return false };
    let enabled = store::allowed(walk.root, path, &binding);
    let link = Arc::new(LinkedMedia { path: path.into(), target: binding.target.clone(), enabled, binding });
    let mut files = Vec::new();
    let mut pending = vec![String::new()];
    let mut candidate = enabled;
    while let Some(tail) = pending.pop() {
        let Ok(dir) = open_beneath(&root, Path::new(&tail), OFlags::DIRECTORY) else { continue };
        let Ok(entries) = Dir::read_from(&dir) else { continue };
        for entry in entries.flatten() {
            let Some(name) = name_path(entry.file_name()).to_str() else { continue };
            if name.starts_with('.') || normalize(name).is_err() { continue; }
            let child = if tail.is_empty() { name.to_owned() } else { format!("{tail}/{name}") };
            let logical = format!("{path}/{child}");
            if walk.settings.config.scan.excluded(&logical) || walk.settings.is_metadata(&logical) { continue; }
            let Ok(stat) = statat(&dir, name, AtFlags::SYMLINK_NOFOLLOW) else { continue };
            match FileType::from_raw_mode(stat.st_mode) {
                FileType::Directory => {
                    if !enabled { candidate = true; break; }
                    pending.push(child);
                }
                FileType::RegularFile if FileKind::of(name).media() => {
                    if !enabled { candidate = true; break; }
                    if let Some(file) = media_entry(&link, &dir, name, &logical) { files.push(file); }
                }
                _ => (),
            }
        }
    }
    if !candidate { return false; }
    let included = !files.is_empty();
    let mut result = walk.inventory.lock().expect("inventory lock");
    result.linked_media.push(link);
    for file in &files {
        for parent in parents(&file.path).take_while(|p| below(p, path)) {
            result.dirs.entry(parent.into()).or_default();
        }
    }
    result.files.extend(files);
    included
}
