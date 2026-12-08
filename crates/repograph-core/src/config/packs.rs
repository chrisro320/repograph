use super::{ConfigSource, PackEvidence, PackInfo, detect::Detect, files::Files, layers, validate::slug};
use crate::{api::PackSource, error::{conflict, invalid, missing}, scan::Repo};
use anyhow::{Context, Result, anyhow, ensure};
use serde::Deserialize;
use std::{
    collections::BTreeSet,
    fs,
    io::{ErrorKind, Write},
    os::unix::ffi::OsStrExt,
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
        ensure!(matches!(self.pack_version, 1 | 2), "不支援資料包版本 {}，請使用 pack_version = 1 或 2。", self.pack_version);
        ensure!(self.info.recommended_plugins.iter().all(|p| crate::plugins::valid_id(p)), "資料包只能推薦外掛識別碼，不能填入路徑或命令。");
        ensure!(self.extends.iter().all(|s| slug(s)), "extends 只能列出資料包識別碼。");
        Ok(())
    }
}

pub fn user_pack_dir() -> Option<PathBuf> {
    let home = std::env::home_dir().filter(|p| p.is_absolute())?;
    let data = std::env::var_os("XDG_DATA_HOME").map(PathBuf::from).filter(|p| p.is_absolute()).unwrap_or_else(|| home.join(".local/share"));
    Some(data.join("repograph/packs"))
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
    ensure!(slug(id), "use: invalid pack name {id:?}");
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
    locate(files, id)?.ok_or_else(|| anyhow!("use: unknown pack {id:?}"))
}

fn toml_stem(name: &[u8]) -> Option<String> {
    let path = Path::new(std::ffi::OsStr::from_bytes(name));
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
            names.extend(toml_stem(e.with_context(key)?.file_name().to_bytes()));
        }
    }
    for (dir, _) in machine_dirs() {
        let entries = match fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(e) if e.kind() == ErrorKind::NotFound => continue,
            Err(e) => return Err(e).with_context(|| format!("pack.detect: {}", dir.display())),
        };
        for e in entries {
            names.extend(toml_stem(e?.file_name().as_bytes()));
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
        ensure!(h.info.name == n, "{}: pack.name must be {n}", found.path.display());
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
        let dir = user_pack_dir().ok_or_else(|| invalid("找不到本機的個人資料夾，無法管理規則包。"))?;
        Ok(Self { dir })
    }
    pub fn dir(&self) -> &Path {
        &self.dir
    }
    fn path(&self, name: &str) -> Result<PathBuf> {
        ensure!(slug(name), invalid(format!("「{name}」不是有效的規則包識別碼。")));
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
        let (header, _) = layers::check_pack(text, Path::new("規則包"), None).map_err(|e| invalid(format!("這不是可用的規則包：{e:#}")))?;
        let mut info = header.info;
        let path = self.path(&info.name)?;
        let previous = self.read(&info.name)?;
        if previous.as_deref().is_some_and(|old| old != text) && !replace {
            return Err(conflict(format!("你的規則包裡已經有「{}」（{}），要取代嗎？", info.label, info.name)));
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
        let text = self.read(name)?.ok_or_else(|| missing(format!("你的規則包裡沒有「{name}」；附帶或專案內的規則包只能關閉，不能從這裡刪除。")))?;
        fs::remove_file(path)?;
        Ok(text)
    }
}
