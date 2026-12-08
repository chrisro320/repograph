use crate::{api::{Ref, RefKind, TargetType}, kinds::extension, paths::normalize, plugins::{ExtractorSection, Point, Registry}, scan::{FileEntry, Repo}};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};
use std::{collections::BTreeMap, fs, io::ErrorKind, num::NonZeroUsize, path::{Path, PathBuf}, sync::Arc};

#[derive(Clone, Debug, Serialize)]
pub struct Origin {
    pub plugin_id: String,
    pub revision: String,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Strength { #[default] Formal, Informal }

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Edge {
    pub target: String,
    pub kind: Arc<str>,
    pub line: Option<NonZeroUsize>,
    #[serde(default)]
    pub strength: Strength,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Symbol {
    pub name: String,
    pub kind: Option<String>,
    pub line: Option<NonZeroUsize>,
    pub scope: Option<String>,
}

fn symbols<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<Symbol>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Wire { Name(String), Detail(Symbol) }
    Ok(Vec::<Wire>::deserialize(d)?.into_iter().map(|s| match s {
        Wire::Name(name) => Symbol { name, kind: None, line: None, scope: None },
        Wire::Detail(s) => s,
    }).collect())
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ExtractedFile {
    pub facets: Map<String, Value>,
    #[serde(default, deserialize_with = "symbols")]
    pub symbols: Vec<Symbol>,
    #[serde(default, skip_serializing)]
    pub refs: Vec<Edge>,
    #[serde(skip_serializing)]
    pub text_excerpt: Option<Arc<str>>,
}

pub struct Contribution {
    pub origin: Arc<Origin>,
    pub files: BTreeMap<Arc<str>, ExtractedFile>,
}
pub type Contributions = BTreeMap<String, Arc<Contribution>>;

pub fn cache_dir(cache: &Path, id: &str, revision: &str) -> PathBuf {
    cache.join("derived").join(id).join(revision).join("files")
}

pub fn eligible<'a>(repo: &'a Repo, section: &'a ExtractorSection) -> impl Iterator<Item = &'a FileEntry> {
    let limit = section.max_file_mb.map_or(u64::MAX, |mb| u64::from(mb) << 20);
    repo.files.iter().filter(move |f| !f.private_key && !f.noise && f.size <= limit && !repo.settings.is_metadata(&f.path)
        && section.extensions.iter().any(|e| e.eq_ignore_ascii_case(extension(&f.path))))
}

pub enum Cached<T> { Miss, Hit(Option<T>) }

pub fn load_cache<T: serde::de::DeserializeOwned>(dir: &Path, path: &str, sha: &str) -> anyhow::Result<Cached<T>> {
    match fs::read(dir.join(path).join(format!("{sha}.json"))) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes).map(Cached::Hit).unwrap_or(Cached::Miss)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(Cached::Miss),
        Err(e) => Err(e.into()),
    }
}

pub(super) fn cached_edges(repo: &Repo) -> anyhow::Result<Vec<Ref>> {
    #[derive(Deserialize)]
    struct Edges { #[serde(default)] refs: Vec<Edge> }
    let registry = Registry::for_project(&repo.root)?;
    let plugins = registry.sections(Point::Extractor, |m| m.extractor.as_ref())?;
    let mut edges = Vec::new();
    if plugins.is_empty() { return Ok(edges); }
    let cache = crate::thumbs::cache::location(&repo.root)?;
    for (plugin_id, revision, section) in plugins {
        let dir = cache_dir(&cache, &plugin_id, &revision);
        if !dir.try_exists()? { continue; }
        let origin = Arc::new(Origin { plugin_id, revision });
        for f in eligible(repo, &section) {
            if !dir.join(f.path.as_ref()).try_exists()? { continue; }
            if let Some(sha) = repo.hash(f)
                && let Cached::Hit(Some(row)) = load_cache::<Edges>(&dir, &f.path, &sha.to_string())? {
                edges.extend(row.refs.iter().map(|e| e.resolve(repo, &f.path, &origin)));
            }
        }
    }
    Ok(edges)
}

impl Edge {
    pub(super) fn resolve(&self, repo: &Repo, from: &Arc<str>, origin: &Arc<Origin>) -> Ref {
        let raw = &self.target;
        let anchor = raw.split_once('#').map(|(_, a)| a.to_owned());
        let path = raw.split(['#', '?']).next().unwrap();
        let (target, target_type, broken) = if super::resolve::scheme(path) || path.starts_with("//") {
            (None, TargetType::External, false)
        } else if path.is_empty() {
            (Some(from.clone()), TargetType::File, false)
        } else if let Ok(p) = normalize(path.trim_start_matches('/')) {
            if let Some((p, ty)) = super::resolve::existing(repo, &p) {
                (Some(p), ty, false)
            } else {
                let broken = !repo.settings.config.scan.excluded(&p);
                (Some(Arc::from(p.as_ref())), TargetType::Missing, broken)
            }
        } else {
            (None, TargetType::Missing, true)
        };
        Ref { from: from.clone(), line: self.line.map_or(1, NonZeroUsize::get), col: 1,
            raw: raw.clone(), kind: RefKind::Extractor(self.kind.clone()), target, anchor, target_type,
            broken, origin: Some(origin.clone()), strength: Some(self.strength) }
    }
}
