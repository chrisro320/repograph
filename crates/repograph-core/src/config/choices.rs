use crate::thumbs::cache::ensure_outside;
use anyhow::{Context, Result};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
};

pub type PackChoices = BTreeMap<String, bool>;

pub struct PackChoiceStore {
    root: PathBuf,
    dir: PathBuf,
    file: PathBuf,
}

impl PackChoiceStore {
    pub fn for_project(root: &Path) -> Result<Option<Self>> {
        Self::named(root, "pack-choices.json")
    }

    pub fn dismissals(root: &Path) -> Result<Option<Self>> {
        Self::named(root, "pack-dismissals.json")
    }

    fn named(root: &Path, filename: &str) -> Result<Option<Self>> {
        let Some(home) = std::env::home_dir().filter(|p| p.is_absolute()) else {
            return Ok(None);
        };
        let dir = std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .unwrap_or_else(|| home.join(".local/share"))
            .join("repograph");
        Ok(Some(Self {
            root: root.canonicalize()?,
            file: dir.join(filename),
            dir,
        }))
    }

    fn all(&self) -> Result<BTreeMap<PathBuf, PackChoices>> {
        match fs::read(&self.file) {
            Ok(bytes) => serde_json::from_slice(&bytes).with_context(|| {
                format!("無法讀取規則包開關紀錄 {}，請修正或刪除這個檔案。", self.file.display())
            }),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(BTreeMap::new()),
            Err(e) => Err(e).with_context(|| format!("無法讀取規則包開關紀錄 {}。", self.file.display())),
        }
    }

    pub fn read(&self) -> Result<PackChoices> {
        Ok(self.all()?.remove(&self.root).unwrap_or_default())
    }

    pub fn set(&self, name: &str, choice: Option<bool>) -> Result<()> {
        ensure_outside(&self.root, &self.file).context("規則包開關紀錄必須放在專案外。")?;
        fs::create_dir_all(&self.dir)?;
        let lock = File::open(&self.dir)?;
        lock.lock()?;
        let mut all = self.all()?;
        let project = all.entry(self.root.clone()).or_default();
        match choice {
            Some(on) => project.insert(name.to_owned(), on),
            None => project.remove(name),
        };
        if project.is_empty() {
            all.remove(&self.root);
        }
        let mut tmp = tempfile::NamedTempFile::new_in(&self.dir)?;
        serde_json::to_writer(tmp.as_file_mut(), &all)?;
        tmp.flush()?;
        tmp.as_file().sync_all()?;
        tmp.persist(&self.file)?;
        Ok(())
    }
}
