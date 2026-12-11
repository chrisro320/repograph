use super::*;
use crate::paths::{name, normalize};
use anyhow::{Context, Result};
use globset::{Glob, GlobSet, GlobSetBuilder};
use std::{
    ffi::OsStr,
    io::ErrorKind,
    path::{Path, PathBuf},
};
#[derive(Debug)]
pub struct Settings {
    pub config: Config,
    pub source: ConfigSource,
    pub path: Option<PathBuf>,
    pub packs: Vec<PackInfo>,
    pub pack_defaults: Vec<String>,
    pub pack_choices: PackChoices,
    pub guide: Option<String>,
    noise_files: GlobSet,
    noise_dirs: GlobSet,
    metadata_files: Vec<PathBuf>,
    project_text: Box<str>,
    scan_key: [u8; 32],
}

impl Settings {
    pub fn load(root: &Path, external: Option<&Path>) -> Result<Self> {
        let choices = match PackChoiceStore::for_project(root)? {
            Some(store) => store.read()?,
            None => PackChoices::new(),
        };
        Self::load_choosing(root, external, choices)
    }

    pub fn open(root: &Path, config: Option<&Path>, catalog: Option<&Path>) -> Result<Self> {
        Self::load(root, effective_config(root, config, catalog).as_deref())?.with_catalog(root, catalog)
    }

    pub fn load_choosing(root: &Path, external: Option<&Path>, choices: PackChoices) -> Result<Self> {
        Self::load_layers(root, external, choices, true)
    }

    pub(crate) fn preview_pack(&self, root: &Path, name: &str) -> Result<Self> {
        let external = self.path.as_deref().filter(|_| self.source == ConfigSource::External);
        let mut choices = self.pack_choices.clone();
        choices.insert(name.to_owned(), true);
        let mut next = Self::load_layers(root, external, choices, false)?;
        next.metadata_files.clone_from(&self.metadata_files);
        Ok(next)
    }

    fn load_layers(root: &Path, external: Option<&Path>, choices: PackChoices, read_guide: bool) -> Result<Self> {
        let files = files::Files::new(root, external).context("config roots")?;
        let file_name = match external {
            Some(p) => p.file_name().context("config: expected a filename")?,
            None => OsStr::new("repograph.toml"),
        };
        let path = files.config_dir().join(file_name);
        let context = || format!("config {}", path.display());
        let Some(file) = files.file(&path).with_context(context)? else {
            if external.is_some() {
                anyhow::bail!("config {} not found", path.display());
            }
            if choices.is_empty() {
                return Self::inferred(root);
            }
            let (config, packs, _) = layers::load(&files, &path, "", &choices).with_context(context)?;
            let mut settings = Self::finish(root, config, ConfigSource::Inferred, None, packs, None)?;
            settings.pack_choices = choices;
            return Ok(settings);
        };
        let text = std::io::read_to_string(file).with_context(context)?;
        let (config, packs, defaults) = layers::load(&files, &path, &text, &choices).with_context(context)?;
        let guide = if let Some(p) = config.taxonomy.guide.as_ref().filter(|_| read_guide) {
            match files.file(&files.config_dir().join(p)) {
                Ok(file) => file.filter(|f| crate::scan::private_file(f).is_ok_and(|private| !private)).and_then(|f| std::io::read_to_string(f).ok()),
                Err(e)
                    if e.downcast_ref::<std::io::Error>()
                        .is_some_and(|e| e.kind() == ErrorKind::PermissionDenied) =>
                {
                    None
                }
                Err(e) => {
                    return Err(e)
                        .with_context(|| format!("taxonomy.guide: {p}"))
                        .with_context(context);
                }
            }
        } else {
            None
        };
        let source = if external.is_some() {
            ConfigSource::External
        } else {
            ConfigSource::Repo
        };
        let mut settings = Self::finish(root, config, source, Some(path), packs, guide)
            .with_context(|| format!("config {}", files.config_dir().join(file_name).display()))?;
        settings.project_text = text.into();
        settings.pack_defaults = defaults;
        settings.pack_choices = choices;
        Ok(settings)
    }

    pub fn edited_taxonomy(&self, root: &Path, text: &str) -> Result<TaxonomyConfig> {
        Ok(self.edited_config(root, text)?.taxonomy)
    }

    pub(crate) fn edited_config(&self, root: &Path, text: &str) -> Result<Config> {
        Ok(self.organization_edit(root, text)?.0)
    }

    pub(crate) fn organization_edit(&self, root: &Path, text: &str) -> Result<(Config, bool)> {
        let path = self.path.as_deref().context("這個專案還沒有設定檔。")?;
        let external = self.source == ConfigSource::External;
        let files = files::Files::new(root, external.then_some(path))?;
        let (mut cfg, packs, defaults) = layers::load(&files, path, text, &self.pack_choices)?;
        let reusable = packs == self.packs && defaults == self.pack_defaults && Self::scan_key(&mut cfg)? == self.scan_key;
        cfg.validate()?;
        Ok((cfg, reusable))
    }

    pub fn project_file_matches(&self, root: &Path) -> bool {
        let Some(path) = self.path.as_deref() else { return false };
        let current = || -> Result<bool> {
            let files = files::Files::new(root, (self.source == ConfigSource::External).then_some(path))?;
            let Some(file) = files.file(path)? else { return Ok(false) };
            let bytes = self.project_text.len() as u64;
            Ok(file.metadata()?.len() == bytes
                && std::io::read_to_string(std::io::Read::take(file, bytes + 1))? == *self.project_text)
        };
        current().unwrap_or(false)
    }

    pub(crate) fn same_scan_as(&self, other: &Self) -> bool {
        self.scan_key == other.scan_key
    }

    fn scan_key(config: &mut Config) -> Result<[u8; 32]> {
        use sha2::{Digest, Sha256};
        let taxonomy = std::mem::take(&mut config.taxonomy);
        let modules = std::mem::take(&mut config.modules);
        let mut digest = Sha256::new();
        let encoded = serde_json::to_writer(&mut digest, &(&*config, &taxonomy.guide));
        config.taxonomy = taxonomy;
        config.modules = modules;
        encoded?;
        Ok(digest.finalize().into())
    }

    pub(crate) fn with_organization(&self, taxonomy: TaxonomyConfig, modules: ModuleConfig, text: &str) -> Self {
        let c = &self.config;
        Self {
            config: Config {
                taxonomy,
                project: c.project.clone(),
                classification: c.classification.clone(),
                scan: c.scan.clone(),
                kinds: c.kinds.clone(),
                covers: c.covers.clone(),
                sets: c.sets.clone(),
                families: c.families.clone(),
                zones: c.zones.clone(),
                units: c.units.clone(),
                references: c.references.clone(),
                structure: c.structure.clone(),
                modules,
                cleanup: c.cleanup.clone(),
                infer: c.infer.clone(),
                review: c.review.clone(),
                planning: c.planning.clone(),
            },
            source: self.source,
            path: self.path.clone(),
            packs: self.packs.clone(),
            pack_defaults: self.pack_defaults.clone(),
            pack_choices: self.pack_choices.clone(),
            guide: self.guide.clone(),
            noise_files: self.noise_files.clone(),
            noise_dirs: self.noise_dirs.clone(),
            metadata_files: self.metadata_files.clone(),
            project_text: text.into(),
            scan_key: self.scan_key,
        }
    }

    pub fn inferred(root: &Path) -> Result<Self> {
        Self::finish(
            root,
            Config::default(),
            ConfigSource::Inferred,
            None,
            Vec::new(),
            None,
        )
    }

    pub(crate) fn is_unit_manifest(&self, path: &str) -> bool {
        self.config.units.iter().any(|u| {
            u.manifest == name(path)
                && u.roots
                    .iter()
                    .any(|g| g.is_match(crate::paths::parent(path)))
        })
    }

    fn finish(
        root: &Path,
        mut config: Config,
        source: ConfigSource,
        path: Option<PathBuf>,
        packs: Vec<PackInfo>,
        guide: Option<String>,
    ) -> Result<Self> {
        let scan_key = Self::scan_key(&mut config)?;
        if config.project.name.is_empty() {
            config.project.name = root
                .file_name()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_else(|| root.display().to_string());
        }
        fn clean(paths: &mut [String], key: &str) -> Result<()> {
            for path in paths {
                if let std::borrow::Cow::Owned(p) =
                    normalize(path).with_context(|| key.to_string())?
                {
                    *path = p;
                }
            }
            Ok(())
        }
        clean(&mut config.scan.exclude, "scan.exclude")?;
        clean(&mut config.project.key_docs, "project.key_docs")?;
        for (id, zone) in &mut config.zones {
            if zone.label.is_empty() {
                zone.label.clone_from(id);
            }
            clean(&mut zone.paths, &format!("zones.{id}.paths"))?;
        }
        config.validate()?;
        for ext in &mut config.references.extensions {
            ext.make_ascii_lowercase();
        }
        let mut globs = GlobSetBuilder::new();
        for pattern in &config.scan.noise_files {
            globs.add(Glob::new(pattern).with_context(|| format!("scan.noise_files: {pattern}"))?);
        }
        let mut dirs = GlobSetBuilder::new();
        for pattern in &config.scan.noise_dirs {
            dirs.add(globset::GlobBuilder::new(pattern).literal_separator(true).build()
                .with_context(|| format!("請檢查 scan.noise_dirs 的目錄樣式「{pattern}」。"))?);
        }
        Ok(Self {
            config,
            source,
            path,
            packs,
            pack_defaults: Vec::new(),
            pack_choices: PackChoices::new(),
            guide,
            noise_files: globs.build().context("scan.noise_files")?,
            noise_dirs: dirs.build().context("scan.noise_dirs")?,
            metadata_files: Vec::new(),
            project_text: Default::default(),
            scan_key,
        })
    }

    pub fn with_catalog(mut self, root: &Path, catalog: Option<&Path>) -> Result<Self> {
        if let Some(p) = catalog {
            let p = std::path::absolute(p)?;
            for path in [
                crate::catalog::backup_path(&p),
                p.with_file_name("cleanup-log.jsonl"),
                p,
            ] {
                let canonical = path.canonicalize().ok();
                for p in std::iter::once(path.as_path()).chain(canonical.as_deref()) {
                    if let Some(rel) = crate::paths::relative_path(p, root)
                        && !self.metadata_files.iter().any(|stored| stored == rel)
                    {
                        self.metadata_files.push(rel.to_owned());
                    }
                }
            }
        }
        Ok(self)
    }
    pub fn is_metadata(&self, path: &str) -> bool {
        below(&crate::paths::collision_key(path), ".repograph") || self.metadata_files.iter().any(|p| crate::paths::same_path(p, Path::new(path)))
    }
    pub fn noise(&self, path: &str, dir: bool, zone: Option<usize>) -> bool {
        zone.is_some_and(|i| self.config.zones[i].hidden()) || self.noisy_path(path, dir)
    }
    pub fn noisy_path(&self, path: &str, dir: bool) -> bool {
        let dirs = if dir {
            path
        } else {
            crate::paths::parent(path)
        };
        self.is_metadata(path)
            || std::iter::once(dirs).chain(crate::paths::parents(dirs))
                .any(|p| self.noise_dirs.is_match(p) || self.noise_dirs.is_match(name(p)))
            || (!dir && (self.noise_files.is_match(name(path)) || self.noise_files.is_match(path)))
    }
}

pub fn companion_config(root: &Path, catalog: Option<&Path>) -> Option<PathBuf> {
    let catalog = std::path::absolute(catalog?).ok()?;
    if crate::paths::relative_path(&catalog, root).is_some() || root.canonicalize().is_ok_and(|r| crate::paths::relative_path(&catalog, &r).is_some()) {
        return None;
    }
    Some(catalog.parent()?.join("repograph.toml"))
}

pub fn effective_config(root: &Path, config: Option<&Path>, catalog: Option<&Path>) -> Option<PathBuf> {
    if let Some(config) = config {
        return Some(config.to_owned());
    }
    if root.join("repograph.toml").exists() {
        return None;
    }
    companion_config(root, catalog).filter(|p| p.is_file())
}
