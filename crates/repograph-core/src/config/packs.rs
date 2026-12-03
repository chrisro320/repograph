use super::{PackInfo, validate::slug};
use crate::{paths::name, scan::Repo};
use anyhow::{Context, Result, bail, ensure};
use serde::Deserialize;
use std::{
    borrow::Cow,
    collections::BTreeSet,
    fs,
    io::ErrorKind,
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
fn locations(root: &Path, dir: &Path) -> [PathBuf; 2] {
    [dir.join("packs"), root.join(".repograph/packs")]
}
pub(super) fn open(root: &Path, dir: &Path, id: &str) -> Result<(PathBuf, Cow<'static, str>)> {
    ensure!(slug(id), "use: invalid pack name {id:?}");
    let filename = format!("{id}.toml");
    for parent in locations(root, dir) {
        let path = parent.join(&filename);
        match fs::read_to_string(&path) {
            Ok(text) => return Ok((path, Cow::Owned(text))),
            Err(e) if e.kind() == ErrorKind::NotFound => (),
            Err(e) => return Err(e).with_context(|| path.display().to_string()),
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
    let mut names: BTreeSet<String> = BUILTINS.iter().map(|(n, _)| n.to_string()).collect();
    for dir in locations(&repo.root, &repo.root) {
        let entries = match fs::read_dir(&dir) {
            Ok(v) => v,
            Err(e) if e.kind() == ErrorKind::NotFound => continue,
            Err(e) => return Err(e.into()),
        };
        for e in entries {
            let p = e?.path();
            if p.extension().is_some_and(|e| e == "toml")
                && let Some(n) = p.file_stem().and_then(|s| s.to_str())
            {
                names.insert(n.into());
            }
        }
    }
    let mut result = Vec::new();
    for n in names {
        let (p, text) = open(&repo.root, &repo.root, &n)?;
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
