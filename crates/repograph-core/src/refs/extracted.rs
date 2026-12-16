use crate::{api::{Ref, RefKind, TargetType}, kinds::extension, paths::normalize, plugins::{ExtractorSection, Point, Registry}, scan::{FileEntry, Repo}};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};
use std::{collections::BTreeMap, fs, io::ErrorKind, num::NonZeroUsize, path::{Path, PathBuf}, sync::Arc};

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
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
    #[serde(default)]
    pub alternatives: Vec<String>,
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

pub fn scoped_cache_dir(cache: &Path, id: &str, revision: &str, repo: &Repo, section: &ExtractorSection) -> anyhow::Result<PathBuf> {
    use sha2::{Digest, Sha256};
    if section.context.is_empty() { return Ok(cache_dir(cache, id, revision)); }
    let matcher = section.context_matcher()?;
    let mut digest = Sha256::new();
    let cancel = std::sync::atomic::AtomicBool::new(false);
    for f in &repo.files {
        if !f.is_linked() && matcher.is_match(f.path.as_ref()) && let Some(hash) = repo.indexed_hash(f, &cancel)? {
            digest.update(f.path.as_bytes());
            digest.update([0]);
            digest.update(hash.0);
        }
    }
    Ok(cache_dir(cache, id, &format!("{revision}-{}", hex::encode(&digest.finalize()[..8]))))
}

pub fn eligible<'a>(repo: &'a Repo, section: &'a ExtractorSection) -> impl Iterator<Item = &'a FileEntry> {
    let limit = section.max_file_mb.map_or(u64::MAX, |mb| u64::from(mb) << 20);
    repo.files.iter().filter(move |f| !f.is_linked() && !f.private_key && !f.noise && f.size <= limit && !repo.settings.is_metadata(&f.path)
        && section.extensions.iter().any(|e| e.eq_ignore_ascii_case(extension(&f.path))))
}

pub fn same_inputs(old: &Repo, new: &Repo, section: &ExtractorSection) -> anyhow::Result<bool> {
    fn key(f: &FileEntry) -> (&str, crate::identity::Identity, bool, bool) {
        (&f.path, f.identity, f.private_key, f.verify_pem)
    }
    if old.root != new.root || eligible(old, section).map(key).ne(eligible(new, section).map(key)) {
        return Ok(false);
    }
    if section.context.is_empty() { return Ok(true); }
    let matcher = section.context_matcher()?;
    let context = |f: &&FileEntry| !f.is_linked() && matcher.is_match(f.path.as_ref());
    Ok(old.files.iter().filter(context).map(key).eq(new.files.iter().filter(context).map(key)))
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
        let dir = scoped_cache_dir(&cache, &plugin_id, &revision, repo, &section)?;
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
        let local = |path: &str| !super::resolve::scheme(path) && !path.starts_with("//");
        let primary = local(path).then(|| normalize(path.trim_start_matches('/')).ok()).flatten();
        let hit = if path.is_empty() { Some((from.clone(), TargetType::File)) }
            else { primary.as_deref().and_then(|p| super::resolve::existing(repo, p)) };
        let hit = hit.or_else(|| self.alternatives.iter().find_map(|alt| {
            let path = alt.split(['#', '?']).next()?;
            if !local(path) { return None; }
            let p = normalize(path.trim_start_matches('/')).ok()?;
            super::resolve::existing(repo, &p)
        }));
        let (target, target_type, broken) = if let Some((p, ty)) = hit {
            (Some(p), ty, false)
        } else if !local(path) || primary.as_deref().is_some_and(|p| super::resolve::excluded_on_disk(repo, p)) {
            (None, TargetType::External, false)
        } else if let Some(p) = primary {
            (Some(Arc::from(p.as_ref())), TargetType::Missing, !repo.excluded_reference(&p))
        } else {
            (None, TargetType::Missing, true)
        };
        Ref { from: from.clone(), line: self.line.map_or(1, NonZeroUsize::get), col: 1,
            raw: raw.clone(), kind: RefKind::Extractor(self.kind.clone()), target, anchor, target_type,
            broken, origin: Some(origin.clone()), strength: Some(self.strength) }
    }
}
