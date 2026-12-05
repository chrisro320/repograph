use anyhow::{Context, Result, ensure};
use rustix::fs::{FlockOperation, flock};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File, OpenOptions},
    io::ErrorKind,
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;

#[derive(Serialize, Deserialize)]
pub struct EnabledPreviewers {
    version: u32,
    enabled: BTreeMap<PathBuf, BTreeSet<String>>,
}

impl EnabledPreviewers {
    pub fn load() -> Result<Self> {
        Self::read(&location()?)
    }

    fn read(file: &Path) -> Result<Self> {
        match File::open(file) {
            Ok(file) => {
                let settings: Self = serde_json::from_reader(std::io::BufReader::new(file))?;
                ensure!(settings.version == 1, "不支援的場景預覽設定版本");
                Ok(settings)
            }
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(Self {
                version: 1,
                enabled: BTreeMap::new(),
            }),
            Err(e) => Err(e.into()),
        }
    }

    pub fn contains(&self, repo: &Path, id: &str) -> bool {
        self.enabled.get(repo).is_some_and(|ids| ids.contains(id))
    }

    pub fn set(repo: &Path, id: String, enabled: bool) -> Result<Self> {
        let file = location()?;
        crate::thumbs::cache::ensure_outside(repo, &file)?;
        let directory = file.parent().unwrap();
        let lock = directory.join("previewers.lock");
        crate::thumbs::cache::ensure_outside(repo, &lock)?;
        fs::create_dir_all(directory)?;
        let guard = OpenOptions::new().write(true).create(true).truncate(false).open(lock)?;
        flock(&guard, FlockOperation::LockExclusive)?;
        let mut settings = Self::read(&file)?;
        let changed = if enabled {
            settings.enabled.entry(repo.to_owned()).or_default().insert(id)
        } else if let Some(ids) = settings.enabled.get_mut(repo) {
            let changed = ids.remove(&id);
            if ids.is_empty() {
                settings.enabled.remove(repo);
            }
            changed
        } else {
            false
        };
        if changed {
            let mut temp = NamedTempFile::new_in(directory)?;
            serde_json::to_writer(&mut temp, &settings)?;
            temp.as_file().sync_all()?;
            temp.persist(&file)?;
            File::open(directory)?.sync_all()?;
        }
        Ok(settings)
    }
}

fn location() -> Result<PathBuf> {
    let base = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .or_else(|| std::env::home_dir().filter(|path| path.is_absolute()).map(|path| path.join(".config")))
        .context("找不到本機設定目錄")?;
    Ok(base.join("repograph/previewers.json"))
}
