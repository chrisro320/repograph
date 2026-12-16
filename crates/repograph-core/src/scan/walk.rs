use super::*;
use crate::paths::normalize;
#[derive(Default)]
pub struct Inventory {
    pub files: Vec<FileEntry>,
    pub dirs: BTreeMap<Arc<str>, DirInfo>,
    pub ignored_dirs: Vec<IgnoredDir>,
    pub linked_media: Vec<Arc<LinkedMedia>>,
    pub(super) pruned: std::collections::HashSet<Box<str>>,
}

pub(super) struct Ancestor<'a> {
    path: &'a Path,
    parent: Option<&'a Ancestor<'a>>,
}

pub(super) struct Walk<'a> {
    pub(super) root: &'a Path,
    pub(super) settings: &'a Settings,
    pub(super) ignores: &'a IgnoreRules,
    pub(super) tracked: &'a [&'a str],
    pub(super) inventory: &'a Mutex<Inventory>,
    pub(super) previous: Option<&'a Repo>,
}

impl Walk<'_> {
    fn tracked(&self, path: &str, dir: bool) -> bool {
        if self.tracked.binary_search(&path).is_ok() { return true; }
        if !dir || self.tracked.is_empty() { return false; }
        let prefix = format!("{path}/");
        self.tracked.get(self.tracked.partition_point(|p| *p < prefix.as_str()))
            .is_some_and(|p| p.starts_with(&prefix))
    }

    fn pruned(&self, rel: &str) {
        self.inventory.lock().unwrap().pruned.insert(rel.into());
    }

    fn skipped(&self, rel: &str, disk: &Path) {
        self.pruned(rel);
        if !rel.is_empty() && !rel.contains('/')
            && let Some(reason) = self.ignores.skipped(rel, disk).or_else(|| self.ignores.skipped(rel, &self.root.join(rel))) {
            self.inventory.lock().unwrap().ignored_dirs.push(reason);
        }
    }
}

pub(super) fn visit(walk: &Walk<'_>, disk: &Path, rel: &str, ancestors: Option<&Ancestor<'_>>) -> Result<bool> {
    let Walk { root, settings, ignores, inventory, .. } = *walk;
    let ctx = ignores.directory(disk);
    let alias = (disk.strip_prefix(root).ok() != Some(Path::new(rel))).then(|| root.join(rel));
    let logical = alias.as_deref().map(|p| ignores.directory(p));
    let dir_ignored = ctx.tagged || ctx.ignored || logical.as_ref().is_some_and(|c| c.tagged || c.ignored);
    if settings.config.scan.gitignore && ctx.tagged && !ignores.included(rel, true) {
        walk.skipped(rel, disk);
        if rel.is_empty() { inventory.lock().unwrap().dirs.insert(rel.into(), DirInfo::default()); }
        return Ok(false);
    }
    let dir = match fs::read_dir(disk) {
        Err(e)
            if !rel.is_empty()
                && matches!(
                    e.kind(),
                    io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
                ) =>
        {
            return Ok(false);
        }
        r => r.with_context(|| format!("read directory {}", disk.display()))?,
    };
    let mut subdirs = Vec::new();
    let mut files = Vec::new();
    let mut linked_child = false;
    let mut header_buffer = [0; header::LIMIT];
    for entry in dir {
        let entry = match entry {
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            r => r?,
        };
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            eprintln!("repograph: skipping non-UTF-8 name in {}", disk.display());
            continue;
        };
        let path = if rel.is_empty() {
            name.to_string()
        } else {
            format!("{rel}/{name}")
        };
        if settings.config.scan.excluded(&path) || normalize(&path).is_err() {
            walk.pruned(&path);
            continue;
        }
        let ty = match entry.file_type() {
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            r => r?,
        };
        #[cfg(windows)]
        let reparse = {
            use std::os::windows::fs::MetadataExt;
            entry.metadata().is_ok_and(|m| m.file_attributes() & windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT != 0)
        };
        #[cfg(unix)]
        let reparse = false;
        let follows_link = ty.is_symlink() || reparse;
        let physical = if follows_link {
            walk.pruned(&path);
            match checked(root, &settings.config.scan, &path) {
                Ok(p) => p,
                Err(e) if matches!(e.downcast_ref(), Some(crate::error::DomainError::BadPath(_))) => {
                    if alias.is_none() && (!settings.config.scan.gitignore || !ctx.matches(&entry.path(), true)
                        || walk.tracked(&path, true) || ignores.included(&path, true))
                    {
                        linked_child |= linked::visit(walk, &path);
                    }
                    continue;
                }
                Err(e) if matches!(e.downcast_ref(), Some(crate::error::DomainError::Excluded(_))) => continue,
                Err(e) => return Err(e),
            }
        } else {
            entry.path()
        };
        let physical_rel = physical
            .strip_prefix(root)
            .expect("checked repository path");
        let Some(physical_key) = crate::paths::repo_key(physical_rel) else { continue };
        if physical_rel != Path::new(&path)
            && settings
                .config
                .scan
                .excluded(&physical_key)
        {
            continue;
        }
        let meta = if follows_link {
            fs::metadata(&physical)
        } else {
            entry.metadata()
        };
        let meta = match meta {
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            m => m?,
        };
        let is_dir = meta.is_dir();
        let git_ignored = ctx.tagged || if physical_rel != Path::new(&path) {
            let logical_match = logical.as_ref().unwrap_or(&ctx).matches(&root.join(&path), is_dir);
            (logical_match && !walk.tracked(&path, is_dir))
                || (ignores.ignored(&physical, is_dir) && !walk.tracked(&physical_key, is_dir))
        } else {
            ctx.matches(&physical, is_dir) && !walk.tracked(&path, is_dir)
        };
        let included = git_ignored && ignores.included(&path, is_dir);
        if git_ignored && settings.config.scan.gitignore && !included {
            if is_dir { walk.skipped(&path, &physical); } else { walk.pruned(&path); }
            continue;
        }
        if meta.is_dir() {
            if physical != disk
                && !std::iter::successors(ancestors, |a| a.parent).any(|a| a.path == physical)
            {
                subdirs.push((physical, path));
            }
        } else if meta.is_file() {
            let declared = settings.config.kind_override(&path);
            #[cfg(unix)]
            let identity = crate::identity::Identity::of(&meta);
            #[cfg(windows)]
            let Ok(identity) = header::scan(&physical).and_then(|file| crate::identity::Identity::file(&file)) else { continue };
            let cached = walk.previous.and_then(|old| old.file(&path)).filter(|f| f.identity == identity && f.header_ready);
            let mut kind = declared.unwrap_or_else(|| FileKind::of(&path));
            let mut private_key = false;
            let mut verify_pem = false;
            let mut header_ready = true;
            let unknown = declared.is_none() && kind == FileKind::Other;
            if let Some(f) = cached {
                kind = f.kind;
                private_key = f.private_key;
                verify_pem = f.verify_pem;
            } else if unknown && meta.len() >= 3 || !kind.media() && meta.len() >= b"-----BEGIN PRIVATE KEY-----".len() as u64 {
                header_ready = false;
                if let Ok(fd) = header::scan(&physical)
                    && let Ok(bytes) = header::read(&fd, &mut header_buffer, meta.len())
                {
                    header_ready = crate::identity::Identity::file(&fd).is_ok_and(|m| m == identity);
                    verify_pem = meta.len() > header::LIMIT as u64 && header::pem_container(bytes);
                    private_key = private_key_header(bytes) || (verify_pem && meta.len() > CONTENT_LIMIT);
                    if !private_key && unknown
                        && let Some(format) = crate::media::Format::detect(&bytes[..bytes.len().min(512)])
                    {
                        kind = FileKind::of_ext(format.ext());
                    }
                }
            }
            let scope = settings.config.classification.iter()
                .find(|r| r.glob.is_match(&path))
                .filter(|_| !settings.is_metadata(&path))
                .map(|r| r.scope)
                .or_else(|| Scope::of(kind)).filter(|_| !private_key);
            files.push(FileEntry {
                kind,
                linked: None,
                git_ignored,
                verify_pem,
                private_key,
                header_ready,
                scope,
                path: path.into(),
                size: meta.len(),
                identity,
                sha256: Default::default(),
                mtime: meta.modified()?,
                width: cached.and_then(|f| f.width),
                height: cached.and_then(|f| f.height),
                zone: None,
                ordinal: 0,
                unit: None,
                noise: git_ignored && !included,
                git: None,
            });
        }
    }
    let here = Ancestor {
        path: disk,
        parent: ancestors,
    };
    let children = subdirs.into_par_iter().map(|(p, rel)| visit(walk, &p, &rel, Some(&here)))
        .try_reduce(|| false, |a, b| Ok(a || b))?;
    let included = ignores.included(rel, false);
    let ignored = dir_ignored && !walk.tracked(rel, true) && !included;
    if ignored && settings.config.scan.gitignore && files.is_empty() && !children && !linked_child {
        walk.skipped(rel, disk);
        return Ok(false);
    }
    let mut result = inventory.lock().expect("inventory lock");
    result.dirs.insert(rel.into(), DirInfo { ignored: ignored && !settings.config.scan.gitignore, included, ..Default::default() });
    result.files.append(&mut files);
    Ok(true)
}
