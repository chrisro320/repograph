use super::{ConfigSource, PackInfo, files::Files, validate::slug};
use crate::{paths::name, scan::Repo};
use anyhow::{Context, Result, bail, ensure};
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
}
pub fn builtin_packs() -> &'static [PackInfo] {
    #[derive(Deserialize)]
    struct Pack { pack: Header }
    static PACKS: std::sync::LazyLock<Vec<PackInfo>> = std::sync::LazyLock::new(|| BUILTINS.iter()
        .map(|(_, text)| toml::from_str::<Pack>(text).expect("embedded pack").pack.info).collect());
    &PACKS
}
pub(super) fn open(files: &Files, id: &str) -> Result<(PathBuf, Cow<'static, str>)> {
    ensure!(slug(id), "use: invalid pack name {id:?}");
    let filename = format!("{id}.toml");
    for parent in files.pack_dirs() {
        let path = parent.join(&filename);
        let key = || format!("use: pack {id:?} at {}", path.display());
        if let Some(file) = files.file(&path).with_context(key)? {
            let text = std::io::read_to_string(file).with_context(key)?;
            return Ok((path, Cow::Owned(text)));
        }
    }
    if let Some((_, text)) = BUILTINS.iter().find(|(n, _)| *n == id) {
        return Ok((
            PathBuf::from("embedded/packs").join(filename),
            Cow::Borrowed(text),
        ));
    }
    bail!("use: unknown pack {id:?}")
}
pub fn suggested_packs(repo: &Repo) -> Result<Vec<PackInfo>> {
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
    let mut result = Vec::new();
    for n in names {
        let (p, text) = open(&files, &n).context("pack.detect")?;
        #[derive(Deserialize)]
        struct File {
            pack: Header,
        }
        let h = toml::from_str::<File>(&text)
            .with_context(|| p.display().to_string())?
            .pack;
        ensure!(h.info.name == n, "{}: pack.name must be {n}", p.display());
        if h.detect.iter().any(|marker| {
            if marker.contains('/') {
                repo.file(marker).is_some()
            } else {
                repo.files.iter().any(|f| name(&f.path) == marker)
            }
        }) {
            result.push(h.info);
        }
    }
    Ok(result)
}
