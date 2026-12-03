use super::*;
use crate::paths::{name, normalize};
use anyhow::{Context, Result, bail};
use globset::{Glob, GlobSet, GlobSetBuilder};
use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
};
#[derive(Debug)]
pub struct Settings {
    pub config: Config,
    pub source: ConfigSource,
    pub path: Option<PathBuf>,
    noise_files: GlobSet,
    metadata_files: Vec<PathBuf>,
}

impl Settings {
    pub fn load(root: &Path, external: Option<&Path>) -> Result<Self> {
        let path = external
            .map(Path::to_path_buf)
            .unwrap_or_else(|| root.join("repograph.toml"));
        let text = match fs::read_to_string(&path) {
            Ok(s) => s,
            Err(e) if external.is_none() && e.kind() == ErrorKind::NotFound => {
                return Self::inferred(root);
            }
            Err(e) => return Err(e).with_context(|| format!("read config {}", path.display())),
        };
        let config: Config =
            serde_ignored::deserialize(toml::de::Deserializer::new(&text), |key| {
                eprintln!("repograph: {}: unknown key {key} (ignored)", path.display());
            })
            .with_context(|| format!("parse config {}", path.display()))?;
        if config.zones.contains_key("_unzoned") {
            bail!("{}: zones._unzoned is reserved", path.display());
        }
        let source = if external.is_some() {
            ConfigSource::External
        } else {
            ConfigSource::Repo
        };
        let real = path.canonicalize()?;
        Self::finish(root, config, source, Some(real))
            .with_context(|| format!("config {}", path.display()))
    }

    pub fn inferred(root: &Path) -> Result<Self> {
        Self::finish(root, Config::default(), ConfigSource::Inferred, None)
    }

    fn finish(
        root: &Path,
        mut config: Config,
        source: ConfigSource,
        path: Option<PathBuf>,
    ) -> Result<Self> {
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
        for rule in &mut config.assets.category_rules {
            clean(
                std::slice::from_mut(&mut rule.prefix),
                "assets.category_rules.prefix",
            )?;
        }
        if let Some(docs) = &mut config.docs {
            for group in [
                &mut docs.canonical,
                &mut docs.spec,
                &mut docs.archive,
                &mut docs.proposal,
            ] {
                clean(group, "docs")?;
            }
        }
        for ext in &mut config.references.extensions {
            ext.make_ascii_lowercase();
        }
        let mut globs = GlobSetBuilder::new();
        for pattern in &config.scan.noise_files {
            globs.add(Glob::new(pattern).with_context(|| format!("scan.noise_files: {pattern}"))?);
        }
        Ok(Self {
            config,
            source,
            path,
            noise_files: globs.build()?,
            metadata_files: Vec::new(),
        })
    }

    pub fn with_catalog(mut self, root: &Path, catalog: Option<&Path>) -> Result<Self> {
        if let Some(p) = catalog {
            let p = std::path::absolute(p)?;
            for path in [p.clone(), p.with_file_name("cleanup-log.jsonl")] {
                let canonical = path.canonicalize().ok();
                for p in std::iter::once(path.as_path()).chain(canonical.as_deref()) {
                    if let Ok(rel) = p.strip_prefix(root)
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
        below(path, ".repograph") || self.metadata_files.iter().any(|p| p == Path::new(path))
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
            || dirs
                .split('/')
                .any(|p| self.config.scan.noise_dirs.iter().any(|n| n == p))
            || (!dir && (self.noise_files.is_match(name(path)) || self.noise_files.is_match(path)))
    }
}
