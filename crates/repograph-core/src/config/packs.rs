use super::{ConfigSource, PackInfo, files::Files, validate::slug};
use crate::{paths::name, scan::Repo};
use anyhow::{Context, Result, anyhow, ensure};
use serde::Deserialize;
use std::{
    borrow::Cow,
    collections::BTreeSet,
    os::unix::ffi::OsStrExt,
    path::{Path, PathBuf},
};
const BUILTINS: &[(&str, &str)] = include!(concat!(env!("OUT_DIR"), "/packs.rs"));

#[derive(Deserialize)]
pub(super) struct Header {
    #[serde(flatten)]
    pub info: PackInfo,
    #[serde(default)]
    pub detect: Vec<String>,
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
        ensure!(self.detect.len() <= 1024 && self.detect.iter().all(|s| s.len() <= 4096), "請縮短或減少資料包的 detect 標記。");
        Ok(())
    }
}
pub fn builtin_packs() -> &'static [PackInfo] {
    #[derive(Deserialize)]
    struct Pack { pack: Header }
    static PACKS: std::sync::LazyLock<Vec<PackInfo>> = std::sync::LazyLock::new(|| BUILTINS.iter()
        .map(|(_, text)| {
            let mut info = toml::from_str::<Pack>(text).expect("embedded pack").pack.info;
            info.builtin = true;
            info
        }).collect());
    &PACKS
}
pub(super) fn locate(files: &Files, id: &str) -> Result<Option<(PathBuf, Cow<'static, str>)>> {
    ensure!(slug(id), "use: invalid pack name {id:?}");
    let filename = format!("{id}.toml");
    for parent in files.pack_dirs() {
        let path = parent.join(&filename);
        let key = || format!("use: pack {id:?} at {}", path.display());
        if let Some(file) = files.file(&path).with_context(key)? {
            let text = std::io::read_to_string(file).with_context(key)?;
            return Ok(Some((path, Cow::Owned(text))));
        }
    }
    Ok(BUILTINS.iter().find(|(n, _)| *n == id).map(|(_, text)| {
        (PathBuf::from("embedded/packs").join(filename), Cow::Borrowed(*text))
    }))
}
pub(super) fn open(files: &Files, id: &str) -> Result<(PathBuf, Cow<'static, str>)> {
    locate(files, id)?.ok_or_else(|| anyhow!("use: unknown pack {id:?}"))
}
pub struct PackCandidate {
    pub info: PackInfo,
    pub detected: bool,
}
pub fn pack_catalog(repo: &Repo) -> Result<Vec<PackCandidate>> {
    let external = repo
        .settings
        .path
        .as_deref()
        .filter(|_| repo.settings.source == ConfigSource::External);
    let files = Files::new(&repo.root, external).context("pack.detect")?;
    let mut names: BTreeSet<String> = BUILTINS.iter().map(|(n, _)| n.to_string()).collect();
    for dir in files.pack_dirs() {
        let key = || format!("pack.detect: {}", dir.display());
        let Some(entries) = files.directory(&dir).with_context(key)? else {
            continue;
        };
        for e in entries {
            let e = e.with_context(key)?;
            let p = Path::new(std::ffi::OsStr::from_bytes(e.file_name().to_bytes()));
            if p.extension().is_some_and(|e| e == "toml")
                && let Some(n) = p.file_stem().and_then(|s| s.to_str())
            {
                names.insert(n.into());
            }
        }
    }
    let mut result = Vec::with_capacity(names.len());
    for n in names {
        let (p, text) = open(&files, &n).context("pack.detect")?;
        #[derive(Deserialize)]
        struct File {
            pack: Header,
        }
        let mut h = toml::from_str::<File>(&text)
            .with_context(|| p.display().to_string())?
            .pack;
        ensure!(h.info.name == n, "{}: pack.name must be {n}", p.display());
        h.validate().with_context(|| p.display().to_string())?;
        h.info.builtin = matches!(text, Cow::Borrowed(_));
        h.info.extends = h.extends;
        let mut detected = false;
        for marker in &h.detect {
            let path = marker.contains('/');
            detected = if marker.contains(['*', '?', '[', '{']) {
                let glob = globset::GlobBuilder::new(marker).literal_separator(true).build()
                    .with_context(|| format!("無法讀取 detect 樣式「{marker}」，請檢查萬用字元。"))?
                    .compile_matcher();
                repo.files.iter().any(|f| glob.is_match(if path { &f.path } else { name(&f.path) }))
            } else if path {
                repo.file(marker).is_some()
            } else {
                repo.files.iter().any(|f| name(&f.path) == marker)
            };
            if detected {
                break;
            }
        }
        result.push(PackCandidate { info: h.info, detected });
    }
    Ok(result)
}
pub fn suggested_packs(repo: &Repo) -> Result<Vec<PackInfo>> {
    Ok(pack_catalog(repo)?.into_iter().filter(|p| p.detected).map(|p| p.info).collect())
}
