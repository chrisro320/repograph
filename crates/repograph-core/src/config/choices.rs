use crate::thumbs::cache::ensure_outside;
use anyhow::{Context, Result};
use std::{
    collections::BTreeMap,
    fs,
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
        let Some(dir) = crate::platform::data_dir() else { return Ok(None) };
        Ok(Some(Self {
            root: root.canonicalize()?,
            file: dir.join(filename),
            dir,
        }))
    }

    fn all(&self) -> Result<BTreeMap<PathBuf, PackChoices>> {
        match fs::read(&self.file) {
            Ok(bytes) => serde_json::from_slice(&bytes).with_context(|| {
                crate::tr!("config.choices.invalid", path = self.file.display())
            }),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(BTreeMap::new()),
            Err(e) => Err(e).with_context(|| crate::tr!("config.choices.read", path = self.file.display())),
        }
    }

    pub fn read(&self) -> Result<PackChoices> {
        Ok(self.all()?.remove(&self.root).unwrap_or_default())
    }

    pub fn set(&self, name: &str, choice: Option<bool>) -> Result<()> {
        ensure_outside(&self.root, &self.file).context(crate::tr!("config.choices.outside"))?;
        fs::create_dir_all(&self.dir)?;
        let _lock = crate::platform_fs::catalog_lock(&crate::platform_fs::open_dir(&self.dir)?)?;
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
