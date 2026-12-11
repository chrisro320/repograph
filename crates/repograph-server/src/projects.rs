use anyhow::{Context, Result};
use serde_json::{Map, Value, json};
use repograph_core::{paths::same_path, platform::{config_dir, data_dir, private_file_options, replace_file}};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, OpenOptions},
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};

pub(crate) const LIMIT: usize = 12;
const LISTING: usize = 500;

#[derive(Clone)]
pub struct Places {
    pub state: PathBuf,
    pub data: PathBuf,
}

impl Places {
    pub fn locate() -> Option<Self> {
        Some(Self {
            state: config_dir()?.join("desktop-state.json"),
            data: data_dir()?,
        })
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Target {
    pub root: PathBuf,
    pub config: Option<PathBuf>,
    pub catalog: Option<PathBuf>,
    pub read_only: bool,
    pub judge: Option<String>,
}

pub(crate) fn text<'a>(entry: &'a Value, key: &str) -> Option<&'a str> {
    entry.get(key).and_then(Value::as_str).filter(|s| !s.is_empty())
}

fn catalog_existed(entry: &Value) -> bool {
    entry.get("catalog_existed").and_then(Value::as_bool).unwrap_or(false)
}

fn same_optional_path(a: Option<&Path>, b: Option<&Path>) -> bool {
    match (a, b) {
        (Some(a), Some(b)) => same_path(a, b),
        (None, None) => true,
        _ => false,
    }
}

impl Target {
    pub(crate) fn from_entry(entry: &Value) -> Option<Self> {
        Some(Self {
            root: PathBuf::from(text(entry, "root")?),
            config: text(entry, "config").map(PathBuf::from),
            catalog: text(entry, "catalog").map(PathBuf::from),
            read_only: entry.get("read_only").and_then(Value::as_bool).unwrap_or(false),
            judge: text(entry, "judge_plugin").map(str::to_owned),
        })
    }

    pub(crate) fn same_place(&self, entry: &Value) -> bool {
        Self::from_entry(entry).is_some_and(|t| {
            same_path(&t.root, &self.root) && same_optional_path(t.config.as_deref(), self.config.as_deref())
                && same_optional_path(t.catalog.as_deref(), self.catalog.as_deref())
        })
    }

    pub(crate) fn issue(&self, catalog_existed: bool) -> Option<String> {
        if !self.root.is_dir() {
            return Some(repograph_core::tr!("server.message_032", arg0 = self.root.display()));
        }
        if let Some(config) = &self.config
            && !config.is_file()
        {
            return Some(repograph_core::tr!("server.message_033", arg0 = config.display()));
        }
        if let Some(catalog) = &self.catalog {
            if !catalog.parent().is_some_and(Path::is_dir) {
                return Some(repograph_core::tr!("server.message_034", arg0 = catalog.parent().unwrap_or(catalog).display()));
            }
            if catalog_existed && !catalog.is_file() {
                return Some(repograph_core::tr!("server.message_035", arg0 = catalog.display()));
            }
        }
        None
    }

    pub(crate) fn issue_for(&self, entry: Option<&Value>) -> Option<String> {
        let existed = entry.is_some_and(|e| {
            catalog_existed(e) && Self::from_entry(e).is_some_and(|t| same_optional_path(t.catalog.as_deref(), self.catalog.as_deref()))
        });
        self.issue(existed)
    }
}

pub(crate) fn stamp(previous: Option<Value>, target: &Target, name: &str) -> Value {
    let mut entry = match previous {
        Some(Value::Object(map)) => map,
        _ => Map::from_iter([("id".to_owned(), json!(uuid::Uuid::new_v4().to_string()))]),
    };
    let same_catalog = Target::from_entry(&Value::Object(entry.clone()))
        .is_some_and(|t| same_optional_path(t.catalog.as_deref(), target.catalog.as_deref()));
    let existed = same_catalog && entry.get("catalog_existed").and_then(Value::as_bool) == Some(true);
    let mut set = |key: &str, value: Option<Value>| match value {
        Some(v) => {
            entry.insert(key.to_owned(), v);
        }
        None => {
            entry.remove(key);
        }
    };
    let path = |p: &Option<PathBuf>| p.as_ref().map(|p| json!(p));
    set("root", Some(json!(target.root)));
    set("config", path(&target.config));
    set("catalog", path(&target.catalog));
    set("read_only", Some(json!(target.read_only)));
    set("judge_plugin", target.judge.as_ref().map(|j| json!(j)));
    set(
        "catalog_existed",
        Some(json!(
            target.catalog.as_ref().is_some_and(|c| c.is_file()) || existed
        )),
    );
    set(
        "last_opened_at",
        Some(json!(
            chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
        )),
    );
    entry.insert("name".to_owned(), json!(name));
    if !entry.contains_key("last_hash") {
        entry.insert("last_hash".to_owned(), json!(""));
    }
    Value::Object(entry)
}

pub(crate) fn slug(root: &Path) -> String {
    let name = root.file_name().and_then(|n| n.to_str()).unwrap_or("");
    let mut out = String::new();
    for c in name.chars().flat_map(char::to_lowercase) {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.is_empty() && !out.ends_with('-') {
            out.push('-');
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    out
}

pub(crate) fn default_catalog(data: &Path, root: &Path, recent: &[Value]) -> PathBuf {
    let base = slug(root);
    let taken = |name: &str| {
        let file = data.join(name).join("catalog.json");
        recent.iter().any(|e| {
            text(e, "catalog").is_some_and(|c| same_path(Path::new(c), &file))
                && text(e, "root").is_none_or(|r| !same_path(Path::new(r), root))
        })
    };
    let name = if base.is_empty() || taken(&base) {
        let digest = hex::encode(Sha256::digest(root.as_os_str().as_encoded_bytes()));
        let short = &digest[..8];
        if base.is_empty() { format!("project-{short}") } else { format!("{base}-{short}") }
    } else {
        base
    };
    data.join(name).join("catalog.json")
}

pub(crate) fn folder(path: &Path) -> Result<PathBuf> {
    if !path.is_absolute() {
        return Err(crate::error::bad(repograph_core::tr!("server.message_036")));
    }
    let dir = path
        .canonicalize()
        .map_err(|_| crate::error::missing(repograph_core::tr!("server.message_037", arg0 = path.display())))?;
    if !dir.is_dir() {
        return Err(crate::error::bad(repograph_core::tr!("server.message_038", arg0 = dir.display())));
    }
    Ok(dir)
}

pub(crate) fn browse(path: &Path) -> Result<Value> {
    let dir = folder(path)?;
    let mut dirs: Vec<(String, PathBuf)> = fs::read_dir(&dir)
        .with_context(|| repograph_core::tr!("server.message_039", arg0 = dir.display()))?
        .filter_map(|e| {
            let e = e.ok()?;
            let name = e.file_name().into_string().ok()?;
            let path = e.path();
            (!name.starts_with('.') && path.is_dir()).then_some((name, path))
        })
        .collect();
    dirs.sort_by_cached_key(|(name, _)| name.to_lowercase());
    let truncated = dirs.len() > LISTING;
    dirs.truncate(LISTING);
    Ok(json!({
        "path": dir,
        "parent": dir.parent(),
        "dirs": dirs.into_iter().map(|(name, path)| json!({"name": name, "path": path})).collect::<Vec<_>>(),
        "truncated": truncated,
    }))
}

pub(crate) struct Recents {
    file: PathBuf,
    lock: Mutex<()>,
}

impl Recents {
    pub(crate) fn new(file: PathBuf) -> Self {
        Self { file, lock: Mutex::new(()) }
    }

    fn read(&self) -> Result<Map<String, Value>> {
        match fs::read(&self.file) {
            Ok(bytes) => match serde_json::from_slice(&bytes) {
                Ok(Value::Object(map)) => Ok(map),
                _ => Err(anyhow::anyhow!(repograph_core::tr!("server.message_040", arg0 = self.file.display()))),
            },
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(Map::from_iter([
                ("version".to_owned(), json!(1)),
                ("recent".to_owned(), json!([])),
                ("prefs".to_owned(), json!({})),
                ("views".to_owned(), json!({})),
            ])),
            Err(e) => Err(e).with_context(|| repograph_core::tr!("server.message_041", arg0 = self.file.display())),
        }
    }

    fn write(&self, state: &Map<String, Value>) -> Result<()> {
        let dir = self.file.parent().context(repograph_core::tr!("server.message_042"))?;
        let name = self.file.file_name().and_then(|n| n.to_str()).unwrap_or("desktop-state.json");
        let tmp = dir.join(format!("{name}.{}.tmp", std::process::id()));
        let bytes = serde_json::to_vec_pretty(state)?;
        let result = (|| -> std::io::Result<()> {
            fs::create_dir_all(dir)?;
            let mut file = private_file_options(OpenOptions::new().write(true).create(true).truncate(true)).open(&tmp)?;
            file.write_all(&bytes)?;
            file.sync_all()?;
            drop(file);
            replace_file(&tmp, &self.file)
        })();
        if result.is_err() {
            let _ = fs::remove_file(&tmp);
        }
        result.with_context(|| repograph_core::tr!("server.message_043", arg0 = self.file.display()))
    }

    fn update<T>(&self, change: impl FnOnce(&mut Vec<Value>, &mut Map<String, Value>) -> Option<T>) -> Result<Option<T>> {
        let _lock = self.lock.lock().expect("recent projects");
        let mut state = self.read()?;
        let mut recent = match state.remove("recent") {
            Some(Value::Array(list)) => list,
            _ => Vec::new(),
        };
        let Some(out) = change(&mut recent, &mut state) else { return Ok(None) };
        state.insert("recent".to_owned(), Value::Array(recent));
        if !state.get("prefs").is_some_and(Value::is_object) {
            state.insert("prefs".to_owned(), json!({}));
        }
        self.write(&state)?;
        Ok(Some(out))
    }

    pub(crate) fn list(&self) -> Result<Vec<Value>> {
        let _lock = self.lock.lock().expect("recent projects");
        Ok(match self.read()?.remove("recent") {
            Some(Value::Array(list)) => list
                .into_iter()
                .filter(|e| text(e, "id").is_some() && text(e, "root").is_some())
                .collect(),
            _ => Vec::new(),
        })
    }

    pub(crate) fn find(&self, id: &str) -> Result<Option<Value>> {
        Ok(self.list()?.into_iter().find(|e| text(e, "id") == Some(id)))
    }

    pub(crate) fn record(&self, entry: Value) -> Result<()> {
        let id = text(&entry, "id").context(repograph_core::tr!("server.message_044"))?.to_owned();
        self.update(|recent, state| {
            recent.retain(|e| text(e, "id") != Some(&id));
            recent.insert(0, entry);
            recent.truncate(LIMIT);
            state.insert("last_project_id".to_owned(), json!(id));
            Some(())
        })?;
        Ok(())
    }

    pub(crate) fn remove(&self, id: &str) -> Result<Option<(Value, usize)>> {
        self.update(|recent, state| {
            let at = recent.iter().position(|e| text(e, "id") == Some(id))?;
            let entry = recent.remove(at);
            if state.get("last_project_id").and_then(Value::as_str) == Some(id) {
                match recent.first().and_then(|e| text(e, "id")) {
                    Some(next) => state.insert("last_project_id".to_owned(), json!(next)),
                    None => state.remove("last_project_id"),
                };
            }
            Some((entry, at))
        })
    }

    pub(crate) fn restore(&self, entry: Value, index: usize) -> Result<()> {
        let id = text(&entry, "id").context(repograph_core::tr!("server.message_044"))?.to_owned();
        self.update(|recent, _| {
            if recent.iter().any(|e| text(e, "id") == Some(&id)) {
                return None;
            }
            recent.insert(index.min(recent.len()), entry);
            recent.truncate(LIMIT);
            Some(())
        })?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_catalog_names_match_the_desktop_app() {
        let data = Path::new("/data/repograph");
        assert_eq!(default_catalog(data, Path::new("/work/openwhispr-1.12"), &[]), data.join("openwhispr-1-12/catalog.json"));
        let taken = [json!({"root": "/elsewhere/Game", "catalog": "/data/repograph/game/catalog.json"})];
        assert_eq!(default_catalog(data, Path::new("/work/game"), &taken), data.join("game-75ff269b/catalog.json"));
        assert_eq!(default_catalog(data, Path::new("/elsewhere/Game"), &taken), data.join("game/catalog.json"));
        assert_eq!(default_catalog(data, Path::new("/work/血蝕症"), &[]), data.join("project-89ad879b/catalog.json"));
    }
}
