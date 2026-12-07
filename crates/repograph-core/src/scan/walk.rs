use super::*;
use crate::paths::normalize;
#[derive(Default)]
pub struct Inventory {
    pub files: Vec<FileEntry>,
    pub dirs: BTreeMap<Arc<str>, DirInfo>,
}

pub(super) struct Ancestor<'a> {
    path: &'a Path,
    parent: Option<&'a Ancestor<'a>>,
}

pub(super) fn walk(
    root: &Path,
    disk: &Path,
    rel: &str,
    settings: &Settings,
    ancestors: Option<&Ancestor<'_>>,
    inventory: &Mutex<Inventory>,
) -> Result<()> {
    let dir = match fs::read_dir(disk) {
        Err(e)
            if !rel.is_empty()
                && matches!(
                    e.kind(),
                    io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
                ) =>
        {
            return Ok(());
        }
        r => r.with_context(|| format!("read directory {}", disk.display()))?,
    };
    let mut subdirs = Vec::new();
    let mut files = Vec::new();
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
            continue;
        }
        let ty = match entry.file_type() {
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            r => r?,
        };
        let physical = if ty.is_symlink() {
            match checked(root, &settings.config.scan, &path) {
                Ok(p) => p,
                Err(e)
                    if matches!(
                        e.downcast_ref::<crate::error::DomainError>(),
                        Some(
                            crate::error::DomainError::BadPath(_)
                                | crate::error::DomainError::Excluded(_)
                        )
                    ) =>
                {
                    continue;
                }
                Err(e) => return Err(e),
            }
        } else {
            entry.path()
        };
        let physical_rel = physical
            .strip_prefix(root)
            .expect("checked repository path");
        if physical_rel != Path::new(&path)
            && settings
                .config
                .scan
                .excluded(&physical_rel.to_string_lossy())
        {
            continue;
        }
        let meta = if ty.is_symlink() {
            fs::metadata(&physical)
        } else {
            entry.metadata()
        };
        let meta = match meta {
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            m => m?,
        };
        if meta.is_dir() {
            if physical != disk
                && !std::iter::successors(ancestors, |a| a.parent).any(|a| a.path == physical)
            {
                subdirs.push((physical, path));
            }
        } else if meta.is_file() {
            let declared = settings.config.kind_override(&path);
            let mut kind = declared.unwrap_or_else(|| FileKind::of(&path));
            let mut private_key = false;
            let mut verify_pem = false;
            let unknown = declared.is_none() && kind == FileKind::Other;
            if (unknown && meta.len() >= 3 || !kind.media() && meta.len() >= b"-----BEGIN PRIVATE KEY-----".len() as u64)
                && let Ok(fd) = header::scan(&physical)
                && let Ok(bytes) = header::read(&fd, &mut header_buffer, meta.len())
            {
                verify_pem = meta.len() > header::LIMIT as u64 && header::pem_container(bytes);
                private_key = private_key_header(bytes) || (verify_pem && meta.len() > CONTENT_LIMIT);
                if !private_key && unknown
                    && let Some(format) = crate::media::Format::detect(&bytes[..bytes.len().min(512)])
                {
                    kind = FileKind::of_ext(format.ext());
                }
            }
            let scope = settings.config.classification.iter()
                .find(|r| r.glob.is_match(&path))
                .filter(|_| !settings.is_metadata(&path))
                .map(|r| r.scope)
                .or_else(|| Scope::of(kind)).filter(|_| !private_key);
            files.push(FileEntry {
                kind,
                verify_pem,
                private_key,
                scope,
                path: path.into(),
                size: meta.len(),
                identity: crate::identity::Identity::of(&meta),
                sha256: Default::default(),
                mtime: meta.modified()?,
                width: None,
                height: None,
                zone: None,
                ordinal: 0,
                unit: None,
                noise: false,
                git: None,
            });
        }
    }
    {
        let mut result = inventory.lock().expect("inventory lock");
        result.dirs.insert(rel.into(), DirInfo::default());
        result.files.append(&mut files);
    }
    let here = Ancestor {
        path: disk,
        parent: ancestors,
    };
    subdirs
        .into_par_iter()
        .try_for_each(|(p, rel)| walk(root, &p, &rel, settings, Some(&here), inventory))
}
