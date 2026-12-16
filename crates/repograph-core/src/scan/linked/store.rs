use super::LinkedMedia;
use crate::{error::DomainError, platform_fs::{catalog_lock, open_root, single_link}, thumbs::cache::ensure_outside};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, fs, io::ErrorKind, path::{Path, PathBuf}, time::SystemTime};

#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub(super) struct Binding {
    pub target: PathBuf,
    pub link_modified: SystemTime,
    pub directory: (u64, u64),
}

type Grants = BTreeMap<PathBuf, BTreeMap<String, Binding>>;

fn location(root: &Path) -> Result<PathBuf> {
    let path = crate::platform::data_dir().context(crate::tr!("config.packs.no_data_dir"))?.join("linked-media.json");
    ensure_outside(root, &path)?;
    Ok(path)
}

fn read(path: &Path) -> Result<Grants> {
    match super::super::header::scan(path) {
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(Grants::new()),
        Err(e) => Err(e.into()),
        Ok(file) => {
            ensure!(file.metadata()?.is_file() && single_link(&file)?, DomainError::BadPath(path.display().to_string()));
            Ok(serde_json::from_reader(file)?)
        }
    }
}

pub(super) fn allowed(root: &Path, path: &str, binding: &Binding) -> bool {
    location(root).and_then(|file| read(&file)).is_ok_and(|grants| {
        grants.get(root).and_then(|project| project.get(path)) == Some(binding)
    })
}

pub(super) fn set(root: &Path, folder: &LinkedMedia, enabled: bool) -> Result<()> {
    let file = location(root)?;
    let dir = file.parent().expect("application data directory");
    fs::create_dir_all(dir)?;
    let parent = open_root(dir)?;
    let _lock = catalog_lock(&parent)?;
    let mut all = read(&file)?;
    let grants = all.entry(root.to_owned()).or_default();
    if enabled {
        folder.resolve_current(root)?;
        grants.insert(folder.path.clone(), folder.binding.clone());
    } else if grants.get(&folder.path) == Some(&folder.binding) {
        grants.remove(&folder.path);
        if grants.is_empty() { all.remove(root); }
    }
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    serde_json::to_writer(tmp.as_file_mut(), &all)?;
    tmp.as_file().sync_all()?;
    tmp.persist(&file)?;
    crate::platform_fs::sync_dir(&parent)?;
    Ok(())
}
