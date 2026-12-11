use super::{ConfigSource, PackEvidence, PackInfo, detect::Detect, files::Files, layers, validate::slug};
use crate::{api::PackSource, error::{conflict, invalid, missing}, scan::Repo};
use anyhow::{Context, Result, anyhow, ensure};
use serde::Deserialize;
use std::{
    collections::BTreeSet,
    fs,
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
};

#[derive(Deserialize)]
pub(super) struct Header {
    #[serde(flatten)]
    pub info: PackInfo,
    #[serde(default)]
    pub detect: Detect,
    #[serde(default = "first_version")]
    pub pack_version: u32,
    #[serde(default)]
    pub extends: Vec<String>,
}
fn first_version() -> u32 { 1 }
impl Header {
    pub fn validate(&self) -> Result<()> {
        ensure!(matches!(self.pack_version, 1 | 2), crate::tr!("config.packs.unsupported_version", version = self.pack_version));
        ensure!(self.info.recommended_plugins.iter().all(|p| crate::plugins::valid_id(p)), crate::tr!("config.packs.plugin_ids"));
        ensure!(self.extends.iter().all(|s| slug(s)), crate::tr!("config.packs.extends_ids"));
        Ok(())
    }
}

pub fn user_pack_dir() -> Option<PathBuf> {
    crate::platform::data_dir().map(|dir| dir.join("packs"))
}

pub fn bundled_pack_dir() -> Option<PathBuf> {
    let beside = std::env::current_exe().ok().and_then(|exe| exe.parent().map(|dir| dir.join("packs")));
    let source = Path::new(env!("CARGO_MANIFEST_DIR")).ancestors().nth(2).map(|root| root.join("packs"));
    beside.into_iter().chain(source).find(|dir| dir.is_dir())
}

fn machine_dirs() -> impl Iterator<Item = (PathBuf, PackSource)> {
    user_pack_dir().map(|dir| (dir, PackSource::User)).into_iter()
        .chain(bundled_pack_dir().map(|dir| (dir, PackSource::Bundled)))
}

pub(super) struct Located {
    pub path: PathBuf,
    pub text: String,
    pub source: PackSource,
}

pub(super) fn locate(files: &Files, id: &str) -> Result<Option<Located>> {
    ensure!(slug(id), crate::tr!("config.packs.invalid_use", id = format_args!("{id:?}")));
    let filename = format!("{id}.toml");
    for (parent, source) in files.pack_dirs().into_iter().zip([PackSource::Config, PackSource::Project]) {
        let path = parent.join(&filename);
        let key = || format!("use: pack {id:?} at {}", path.display());
        if let Some(file) = files.file(&path).with_context(key)? {
            let text = std::io::read_to_string(file).with_context(key)?;
            return Ok(Some(Located { path, text, source }));
        }
    }
    for (dir, source) in machine_dirs() {
        let path = dir.join(&filename);
        match fs::read_to_string(&path) {
            Ok(text) => return Ok(Some(Located { path, text, source })),
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            Err(e) => return Err(e).with_context(|| format!("use: pack {id:?} at {}", path.display())),
        }
    }
    Ok(None)
}
pub(super) fn open(files: &Files, id: &str) -> Result<Located> {
    locate(files, id)?.ok_or_else(|| anyhow!(crate::tr!("config.packs.unknown_use", id = format_args!("{id:?}"))))
}

fn toml_stem(name: &std::ffi::OsStr) -> Option<String> {
    let path = Path::new(name);
    path.extension().is_some_and(|e| e == "toml").then(|| path.file_stem()?.to_str().map(str::to_owned)).flatten()
}

pub struct PackCandidate {
    pub info: PackInfo,
    pub detected: bool,
    pub evidence: Vec<PackEvidence>,
    pub revision: [u8; 32],
}
pub fn pack_catalog(repo: &Repo) -> Result<Vec<PackCandidate>> {
    let external = repo
        .settings
        .path
        .as_deref()
        .filter(|_| repo.settings.source == ConfigSource::External);
    let files = Files::new(&repo.root, external).context("pack.detect")?;
    let mut names = BTreeSet::new();
    for dir in files.pack_dirs() {
        let key = || format!("pack.detect: {}", dir.display());
        let Some(entries) = files.directory(&dir).with_context(key)? else {
            continue;
        };
        for e in entries {
            names.extend(toml_stem(crate::platform_fs::name_path(e.with_context(key)?.file_name())));
        }
    }
    for (dir, _) in machine_dirs() {
        let entries = match fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(e) if e.kind() == ErrorKind::NotFound => continue,
            Err(e) => return Err(e).with_context(|| format!("pack.detect: {}", dir.display())),
        };
        for e in entries {
            names.extend(toml_stem(&e?.file_name()));
        }
    }
    let mut result = Vec::with_capacity(names.len());
    for n in names {
        let found = open(&files, &n).context("pack.detect")?;
        #[derive(Deserialize)]
        struct File {
            pack: Header,
        }
        let mut h = toml::from_str::<File>(&found.text)
            .with_context(|| found.path.display().to_string())?
            .pack;
        ensure!(h.info.name == n, crate::tr!("config.packs.catalog_name", path = found.path.display(), name = n));
        h.validate().with_context(|| found.path.display().to_string())?;
        h.info.source = found.source;
        h.info.path = found.path;
        h.info.extends = h.extends;
        let evidence = h.detect.evidence(repo);
        use sha2::{Digest, Sha256};
        let revision = Sha256::digest(found.text.as_bytes()).into();
        result.push(PackCandidate { info: h.info, detected: !evidence.is_empty(), evidence, revision });
    }
    Ok(result)
}
pub fn suggested_packs(repo: &Repo) -> Result<Vec<PackInfo>> {
    Ok(pack_catalog(repo)?.into_iter().filter(|p| p.detected).map(|p| p.info).collect())
}

pub struct Installed {
    pub info: PackInfo,
    pub previous: Option<String>,
}

pub struct UserPacks {
    dir: PathBuf,
}
impl UserPacks {
    pub fn open() -> Result<Self> {
        let dir = user_pack_dir().ok_or_else(|| invalid(crate::tr!("config.packs.no_data_dir")))?;
        Ok(Self { dir })
    }
    pub fn dir(&self) -> &Path {
        &self.dir
    }
    fn path(&self, name: &str) -> Result<PathBuf> {
        ensure!(slug(name), invalid(crate::tr!("config.packs.invalid_id", name = name)));
        Ok(self.dir.join(format!("{name}.toml")))
    }
    pub fn read(&self, name: &str) -> Result<Option<String>> {
        match fs::read_to_string(self.path(name)?) {
            Ok(text) => Ok(Some(text)),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.into()),
        }
    }
    pub fn install(&self, text: &str, replace: bool) -> Result<Installed> {
        let (header, _) = layers::check_pack(text, Path::new(&crate::tr!("config.packs.input")), None).map_err(|e| invalid(crate::tr!("config.packs.invalid_pack", e = format_args!("{e:#}"))))?;
        let mut info = header.info;
        let path = self.path(&info.name)?;
        let previous = self.read(&info.name)?;
        if previous.as_deref().is_some_and(|old| old != text) && !replace {
            return Err(conflict(crate::tr!("config.packs.replace", label = info.label, name = info.name)));
        }
        fs::create_dir_all(&self.dir)?;
        let mut tmp = tempfile::NamedTempFile::new_in(&self.dir)?;
        tmp.write_all(text.as_bytes())?;
        tmp.as_file().sync_all()?;
        tmp.persist(&path)?;
        info.source = PackSource::User;
        info.path = path;
        Ok(Installed { info, previous })
    }
    pub fn remove(&self, name: &str) -> Result<String> {
        let path = self.path(name)?;
        let text = self.read(name)?.ok_or_else(|| missing(crate::tr!("config.packs.not_user_pack", name = name)))?;
        fs::remove_file(path)?;
        Ok(text)
    }
}
