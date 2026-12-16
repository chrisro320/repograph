mod content;
pub use content::ContentHash;
mod dimensions;
mod git_state;
mod families;
mod header;
mod ignores;
mod linked;
pub use linked::LinkedMedia;
pub use ignores::IgnoreRules;
pub use families::LogicalFamily;
pub use header::{private_file, private_key_header};
pub(crate) use header::{CONTENT_LIMIT, private_stream};

mod probes;
mod walk;
use crate::kinds::extension;
use crate::{
    access::checked,
    api::*,
    config::{Settings, Zone},
    paths::parents,
};
use anyhow::{Context, Result, ensure};
use dimensions::dimensions;
use git_state::git_states;
use rayon::prelude::*;
use std::{
    collections::BTreeMap,
    fs,
    io::{self, Read},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::SystemTime,
};
pub use walk::Inventory;
pub fn root(path: &Path) -> Result<PathBuf> {
    let root = path
        .canonicalize()
        .with_context(|| format!("open repository {}", path.display()))?;
    ensure!(root.is_dir(), "not a directory: {}", root.display());
    Ok(root)
}
pub struct FileEntry {
    pub path: Arc<str>,
    pub size: u64,
    pub(crate) identity: crate::identity::Identity,
    pub(crate) sha256: std::sync::OnceLock<ContentHash>,
    pub kind: FileKind,
    pub git_ignored: bool,
    pub private_key: bool,
    pub(crate) linked: Option<Arc<LinkedMedia>>,
    pub(crate) verify_pem: bool,
    header_ready: bool,
    pub(crate) scope: Option<Scope>,
    pub mtime: SystemTime,
    pub width: Option<usize>,
    pub height: Option<usize>,
    pub zone: Option<usize>,
    pub(crate) ordinal: usize,
    pub(crate) unit: Option<usize>,
    pub noise: bool,
    pub git: Option<GitFileState>,
}

#[derive(Default)]
pub struct DirInfo {
    pub files: usize,
    pub bytes: u64,
    pub media: usize,
    pub(crate) code: usize,
    pub(crate) docs: usize,
    pub(crate) ignored: bool,
    pub(crate) data: usize,
    pub(crate) tracked: bool,
    pub(crate) included: bool,
}
#[derive(Clone, Copy, Default, serde::Serialize)]
pub struct FileComposition {
    pub files: usize,
    pub media: usize,
    pub docs: usize,
    pub code: usize,
}
impl FileComposition {
    fn add_file(&mut self, file: &FileEntry) {
        if !file.noise {
            self.files += 1;
            self.media += usize::from(file.kind.media());
            self.docs += usize::from(file.kind == FileKind::Doc);
            self.code += usize::from(file.kind == FileKind::Code);
        }
    }
    fn merge(self, other: Self) -> Self {
        Self {
            files: self.files + other.files,
            media: self.media + other.media,
            docs: self.docs + other.docs,
            code: self.code + other.code,
        }
    }
}
pub struct Repo {
    pub root: PathBuf,
    pub settings: Settings,
    inventory: Arc<Inventory>,
    probes: probes::Probes,
    pub(crate) omitted: Option<Vec<bool>>,
    pub ignores: Arc<IgnoreRules>,
    pub(crate) configured_zones: usize,
    pub git_available: bool,
    pub composition: FileComposition,
}
impl std::ops::Deref for Repo {
    type Target = Inventory;
    fn deref(&self) -> &Inventory {
        &self.inventory
    }
}

impl Repo {
    pub(crate) fn inventory_mut(&mut self) -> &mut Inventory {
        Arc::get_mut(&mut self.inventory).expect("inventory not yet published")
    }
    pub(crate) fn with_settings(&self, settings: Settings) -> Self {
        Self {
            root: self.root.clone(),
            settings,
            inventory: self.inventory.clone(),
            probes: Default::default(),
            omitted: None,
            ignores: self.ignores.clone(),
            configured_zones: self.configured_zones,
            git_available: self.git_available,
            composition: self.composition,
        }
    }
    pub fn scan(root: PathBuf, settings: Settings) -> Result<Self> {
        Self::scan_with_previous(root, settings, None)
    }
    pub(crate) fn scan_with_previous(root: PathBuf, mut settings: Settings, previous: Option<&Repo>) -> Result<Self> {
        #[cfg(not(target_os = "linux"))]
        let root = self::root(&root)?;
        let previous = previous.filter(|old| old.root == root && old.settings.config.kinds == settings.config.kinds);
        let inventory = Mutex::new(Inventory::default());
        let git = git_states(&root)?;
        let mut tracked: Vec<_> = git.iter().flatten()
            .filter(|(_, state)| **state == GitFileState::Tracked)
            .map(|(p, _)| p.as_str()).collect();
        tracked.sort_unstable();
        let ignores = Arc::new(IgnoreRules::new(&root, &settings.config));
        let walk = walk::Walk { root: &root, settings: &settings, ignores: &ignores, tracked: &tracked, inventory: &inventory, previous };
        walk::visit(&walk, &root, "", None)?;
        let Inventory {
            mut files,
            mut dirs,
            mut ignored_dirs,
            mut linked_media,
            pruned,
        } = inventory.into_inner().expect("inventory lock");
        ignored_dirs.sort_unstable_by(|a, b| a.path.cmp(&b.path));
        linked_media.sort_unstable_by(|a, b| a.path.cmp(&b.path));
        files.par_sort_unstable_by(|a, b| a.path.cmp(&b.path));
        for f in &files {
            let tracked = git.as_ref().and_then(|g| g.get(f.path.as_ref())) == Some(&GitFileState::Tracked);
            for p in parents(&f.path) {
                let dir = dirs.get_mut(p).expect("walked parent");
                dir.files += 1;
                dir.bytes += f.size;
                dir.media += usize::from(f.kind.media());
                dir.code += usize::from(f.kind == FileKind::Code);
                dir.docs += usize::from(f.kind == FileKind::Doc);
                dir.data += usize::from(f.kind == FileKind::Data);
                dir.tracked |= tracked;
                if f.git_ignored && !f.noise { dir.included = true; dir.ignored = false; }
            }
        }
        let configured_zones = settings.config.zones.len();
        settings.config.infer_zones(
            files.iter().map(|f| f.path.as_ref()),
            dirs.iter().map(|(p, d)| (p.as_ref(), d)),
            |p| files.binary_search_by(|f| f.path.as_ref().cmp(p)).is_ok(),
        );
        let composition = files.par_iter_mut().enumerate().fold(FileComposition::default, |mut counts, (ordinal, f)| {
            f.zone = settings.config.owner(&f.path).map(|(i, _)| i);
            f.ordinal = ordinal;
            f.noise |= settings.noise(&f.path, false, f.zone);
            if !f.is_linked() && let Some(git) = &git {
                let state = git
                    .get(f.path.as_ref())
                    .copied()
                    .or_else(|| {
                        parents(&f.path).find_map(|p| git.get(p).map(|_| GitFileState::Untracked))
                    })
                    .unwrap_or(GitFileState::Ignored);
                f.git = Some(state);
            }
            if !f.private_key && !f.is_linked() && f.kind == FileKind::Image && f.width.is_none()
                && let Ok(path) = checked(&root, &settings.config.scan, &f.path)
                && let Some((width, height)) = dimensions(&path, extension(&f.path))
            {
                f.width = Some(width);
                f.height = Some(height);
            }
            counts.add_file(f);
            counts
        }).reduce(FileComposition::default, FileComposition::merge);
        Ok(Self {
            root,
            settings,
            inventory: Arc::new(Inventory { files, dirs, ignored_dirs, linked_media, pruned }),
            probes: Default::default(),
            omitted: None,
            ignores,
            configured_zones,
            git_available: git.is_some(),
            composition,
        })
    }

    pub fn excluded(&self, rel: &str) -> bool {
        if self.settings.config.scan.excluded(rel) { return true; }
        if self.omitted.is_some() { return false; }
        if !self.settings.config.scan.gitignore || self.file(rel).is_some() || self.dirs.contains_key(rel) { return false; }
        let path = self.root.join(rel);
        self.ignores.ignored(&path, rel.ends_with('/') || path.is_dir())
    }
    pub(crate) fn visible(&self, f: &FileEntry) -> bool {
        self.omitted.as_ref().is_none_or(|m| !m[f.ordinal])
    }
    pub fn file(&self, path: &str) -> Option<&FileEntry> {
        self.files
            .binary_search_by(|f| f.path.as_ref().cmp(path))
            .ok()
            .map(|i| &self.files[i]).filter(|f| self.visible(f))
    }
    pub fn zone(&self, idx: Option<usize>) -> Option<(&str, &Zone)> {
        idx.and_then(|i| self.settings.config.zones.get_index(i))
            .map(|(id, z)| (id.as_str(), z))
    }
    pub fn disk(&self, rel: &str) -> Result<PathBuf> {
        checked(&self.root, &self.settings.config.scan, rel)
    }
    pub(crate) fn classifiable_content(&self, f: &FileEntry) -> bool {
        !f.private_key && (!f.verify_pem || self.open(&f.path).is_ok())
    }

    pub fn open(&self, path: &str) -> Result<fs::File> {
        let fd = crate::access::open(&self.root, &self.settings.config.scan, path)?;
        if private_file(&fd)? {
            return Err(crate::error::missing(crate::tr!("scan.private_contents")));
        }
        Ok(fd)
    }
    pub fn read_limited(&self, file: &FileEntry, limit: u64) -> Result<Vec<u8>> {
        let fd = self.open(&file.path)?;
        let mut bytes = Vec::with_capacity(file.size.min(limit) as usize);
        fd.take(limit).read_to_end(&mut bytes)?;
        Ok(bytes)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scan_includes_ignored_files_and_reads_image_headers() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        assert!(
            std::process::Command::new("git")
                .arg("-C")
                .arg(root)
                .args(["init", "-q"])
                .status()
                .unwrap()
                .success()
        );
        fs::write(root.join(".gitignore"), "cache/\n").unwrap();
        fs::create_dir(root.join("cache")).unwrap();
        fs::write(
            root.join("cache/pic.png"),
            b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\x01\x40\0\0\0\xa0\x08\x06\0\0\0",
        )
        .unwrap();
        fs::write(root.join("new.md"), "").unwrap();
        fs::create_dir(root.join("node_modules")).unwrap();
        fs::write(root.join("node_modules/a.js"), "").unwrap();
        assert!(
            std::process::Command::new("git")
                .arg("-C")
                .arg(root)
                .args(["add", "--", ".gitignore"])
                .status()
                .unwrap()
                .success()
        );
        let mut settings = Settings::inferred(root).unwrap();
        settings.config.scan.gitignore = false;
        settings.config.scan.exclude.push("node_modules".into());
        let repo = Repo::scan(root.into(), settings).unwrap();
        assert!(repo.git_available);
        assert_eq!(repo.files.len(), 3);
        assert_eq!(
            repo.file(".gitignore").unwrap().git,
            Some(GitFileState::Tracked)
        );
        assert_eq!(
            repo.file("new.md").unwrap().git,
            Some(GitFileState::Untracked)
        );
        let f = repo.file("cache/pic.png").unwrap();
        assert_eq!(f.git, Some(GitFileState::Ignored));
        assert_eq!((f.width, f.height), (Some(320), Some(160)));
        assert!(f.git_ignored && f.noise);
    }
    #[test]
    fn incremental_headers_follow_replacements_and_kind_overrides() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let p = root.join("sample.bin");
        fs::write(&p, "-----BEGIN PRIVATE KEY-----\nprotected").unwrap();
        let scan = |previous, kind| {
            let mut settings = Settings::inferred(root).unwrap();
            if let Some(kind) = kind { settings.config.kinds.insert("bin".into(), kind); }
            Repo::scan_with_previous(root.into(), settings, previous).unwrap()
        };
        let first = scan(None, None);
        assert!(first.file("sample.bin").unwrap().private_key);
        fs::write(&p, b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\0\x20\0\0\0\x10\x08\x06\0\0\0").unwrap();
        let next = scan(Some(&first), None);
        let f = next.file("sample.bin").unwrap();
        assert!(!f.private_key);
        assert_eq!(f.kind, FileKind::Image);
        let last = scan(Some(&next), Some(FileKind::Data));
        assert_eq!(last.file("sample.bin").unwrap().kind, FileKind::Data);
    }
    #[test]
    fn svg_viewbox_supplies_intrinsic_aspect_ratio() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("icon.svg");
        fs::write(&p, "<?xml version='1.0'?>\n<!-- icon --><svg width='60px' viewBox='0 0 30 15'><path/></svg>").unwrap();
        assert_eq!(dimensions(&p, "svg"), Some((60, 30)));
    }
}
