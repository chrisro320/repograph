mod exec;
mod legacy;
mod manifest;
mod package;
mod sections;
pub use manifest::{CapabilitySet, Extension, Lifecycle, Manifest, NegotiatedCapabilities, Permission, PermissionKind, Point, negotiate_capabilities, valid_id};
pub use sections::{CheckCategory, CheckSection, ExtractorOutput, ExtractorSection, FileAction, FileActionSection, ImporterSection, ImporterSourceKind, JudgeModality, JudgeSection, MountPoint, PanelSection, PreviewerSection, RenderMode, WorkbenchSection};
use crate::{error::{conflict, invalid, missing}, thumbs::cache::ensure_outside};
use anyhow::{Context, Result};
use legacy::Legacy;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::{BTreeMap, BTreeSet}, env, ffi::OsStr, fs::{self, File}, io::{ErrorKind, Write}, os::unix::fs::MetadataExt, path::{Path, PathBuf}, sync::{Arc, Mutex}};
use uuid::Uuid;

#[derive(Deserialize, Serialize)]
struct Version { key: Uuid, manifest: Arc<Manifest> }
#[derive(Deserialize, Serialize)]
struct Installed { current: Version, previous: Option<Version>, enabled_in: BTreeSet<PathBuf> }
#[derive(Default, Deserialize, Serialize)]
struct Inventory {
    installed: BTreeMap<String, Installed>,
    disabled_local: BTreeMap<String, BTreeSet<PathBuf>>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    exec_overrides: BTreeMap<String, BTreeMap<String, PathBuf>>,
}

impl Inventory {
    fn override_for(&self, id: &str, target: &str) -> Option<&Path> {
        self.exec_overrides.get(id)?.get(target).map(PathBuf::as_path)
    }
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Source { Package, LocalRegistration }
#[derive(Clone, Serialize)]
pub struct PluginInfo {
    pub id: String,
    pub name: String,
    pub description: String,
    pub author: Option<String>,
    pub author_verified: bool,
    pub version: Option<String>,
    pub source: Source,
    pub source_url: Option<String>,
    pub extensions: Vec<Extension>,
    pub permissions: Vec<Permission>,
    pub revision: String,
    pub previous_version: Option<String>,
    pub recommended: bool,
    pub enabled: bool,
    pub programs: Vec<ProgramStatus>,
}
#[derive(Clone, Serialize)]
pub struct ProgramStatus {
    pub name: String,
    pub purpose: String,
    pub path: Option<PathBuf>,
    pub custom: bool,
    pub problem: Option<String>,
}
#[derive(Clone)]
pub struct Program {
    pub id: String,
    pub revision: String,
    pub path: PathBuf,
    pub timeout_ms: u64,
    pub package: Option<PathBuf>,
    pub settings: PathBuf,
    pub domains: Arc<[String]>,
    pub reads_items: bool,
}

pub struct PointProgram {
    pub program: Program,
    pub point: Point,
    pub manifest: Option<Arc<Manifest>>,
    pub capabilities: NegotiatedCapabilities,
    pub exec_paths: BTreeMap<String, PathBuf>,
    pub missing_exec: Vec<String>,
}

struct Cached<T>(Mutex<Option<([u64; 4], Arc<T>)>>);
impl<T> Default for Cached<T> { fn default() -> Self { Self(Mutex::new(None)) } }
impl<T> Cached<T> {
    fn load(&self, path: &Path, read: impl FnOnce(&Path) -> Result<T>) -> Result<Arc<T>> {
        let stamp = match fs::metadata(path) {
            Ok(m) => [m.dev(), m.ino(), m.ctime() as u64, m.ctime_nsec() as u64],
            Err(e) if e.kind() == ErrorKind::NotFound => [0; 4],
            Err(e) => return Err(e.into()),
        };
        let mut cache = self.0.lock().expect("plugin inventory");
        if let Some((key, data)) = &*cache && *key == stamp { return Ok(data.clone()); }
        let data = Arc::new(read(path)?);
        *cache = Some((stamp, data.clone()));
        Ok(data)
    }
}
fn inventory(path: &Path) -> Result<Inventory> {
    match File::open(path) {
        Ok(f) => serde_json::from_reader(f).context("無法讀取本機的外掛清單，請檢查資料檔。"),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(Inventory::default()),
        Err(e) => Err(e).context("無法讀取本機的外掛清單。"),
    }
}
fn registered_key(p: &legacy::Entry) -> String {
    let mut hash = Sha256::new();
    hash.update(p.path.as_os_str().as_encoded_bytes());
    hash.update(p.timeout_ms.to_le_bytes());
    hex::encode(hash.finalize())
}
fn unknown() -> anyhow::Error { missing("這台電腦沒有安裝這個外掛。") }
fn stale() -> anyhow::Error { conflict("外掛版本已變更，請重新查看用途與權限。") }
fn disabled() -> anyhow::Error { conflict("這個外掛尚未在本專案啟用，請到設定開啟。") }

impl Installed {
    fn require_enabled(&self, root: &Path) -> Result<()> {
        if self.enabled_in.contains(root) { Ok(()) } else { Err(disabled()) }
    }

    fn require_exec(&self, target: &str) -> Result<()> {
        if self.current.manifest.permissions.iter().any(|p| p.kind == PermissionKind::Exec && p.target == target) {
            Ok(())
        } else {
            Err(invalid(format!("這個外掛沒有宣告執行 {target:?} 的權限。")))
        }
    }

    fn programs(&self, id: &str, state: &Inventory, root: &Path, search_path: Option<&OsStr>) -> Vec<ProgramStatus> {
        self.current.manifest.permissions.iter().filter(|p| p.kind == PermissionKind::Exec).map(|p| {
            let custom = state.override_for(id, &p.target);
            let (path, problem) = match exec::locate(root, &p.target, custom, search_path) {
                Ok(Some(found)) => (Some(found), None),
                Ok(None) => (None, Some(format!("找不到 {}，相關功能會略過；請安裝後加入 PATH，或指定程式位置。", p.target))),
                Err(e) => (custom.map(Path::to_path_buf), Some(e.to_string())),
            };
            ProgramStatus { name: p.target.clone(), purpose: p.purpose.clone(), path, custom: custom.is_some(), problem }
        }).collect()
    }
}

pub struct Registry {
    root: PathBuf,
    data: PathBuf,
    file: PathBuf,
    legacy_file: PathBuf,
    cached: Cached<Inventory>,
    registered: Cached<Legacy>,
}
impl Registry {
    pub fn for_project(root: &Path) -> Result<Self> {
        let home = std::env::home_dir().filter(|p| p.is_absolute()).context("找不到本機的個人資料夾。")?;
        let data = std::env::var_os("XDG_DATA_HOME").map(PathBuf::from).filter(|p| p.is_absolute()).unwrap_or_else(|| home.join(".local/share")).join("repograph/plugins");
        Ok(Self { root: root.canonicalize()?, file: data.join("registry.json"), data, legacy_file: home.join(".config/repograph/tools.toml"), cached: Default::default(), registered: Default::default() })
    }
    fn packages(&self) -> Result<Arc<Inventory>> {
        self.cached.load(&self.file, |file| {
            ensure_outside(&self.root, file).context("外掛清單必須放在專案外。")?;
            inventory(file)
        })
    }
    fn local(&self) -> Result<Arc<Legacy>> {
        self.registered.load(&self.legacy_file, |file| {
            ensure_outside(&self.root, file).context("本機登記必須放在專案外。")?;
            Legacy::read(file)
        })
    }
    fn directory(&self, key: Uuid) -> PathBuf { self.data.join("packages").join(key.to_string()) }
    fn write<T>(&self, change: impl FnOnce(&mut Inventory) -> Result<T>) -> Result<T> {
        ensure_outside(&self.root, &self.data).context("外掛資料夾必須放在專案外。")?;
        ensure_outside(&self.root, &self.file).context("外掛清單必須放在專案外。")?;
        ensure_outside(&self.root, &self.data.join("packages")).context("外掛資料夾必須放在專案外。")?;
        fs::create_dir_all(&self.data)?;
        let lock = File::open(&self.data)?;
        lock.lock()?;
        let mut state = inventory(&self.file)?;
        let result = change(&mut state)?;
        let mut tmp = tempfile::NamedTempFile::new_in(&self.data)?;
        serde_json::to_writer(tmp.as_file_mut(), &state)?;
        tmp.flush()?;
        tmp.as_file().sync_all()?;
        tmp.persist(&self.file)?;
        Ok(result)
    }
    pub fn with_grant<T>(&self, id: &str, revision: &str, use_grant: impl FnOnce() -> Result<T>) -> Result<T> {
        ensure_outside(&self.root, &self.data)?;
        fs::create_dir_all(&self.data)?;
        let lock = File::open(&self.data)?;
        lock.lock_shared()?;
        let state = self.packages()?;
        if let Some(p) = state.installed.get(id) {
            p.require_enabled(&self.root)?;
            if Uuid::try_parse(revision).ok() != Some(p.current.key) { return Err(stale()); }
        } else if self.resolve(id)?.revision != revision {
            return Err(stale());
        }
        use_grant()
    }
    pub fn install(&self, source: &Path) -> Result<String> {
        if !source.is_absolute() { return Err(invalid("請輸入外掛資料夾的完整路徑。")); }
        let source = source.canonicalize().map_err(|_| invalid("找不到外掛資料夾，請重新選擇。"))?;
        let (id, obsolete) = self.write(|state| {
            let packages = self.data.join("packages");
            fs::create_dir_all(&packages)?;
            let installed = packages.canonicalize()?;
            if installed.starts_with(&source) || source.starts_with(&installed) { return Err(invalid("請選擇獨立的外掛來源資料夾，不要選本機外掛庫。")); }
            let stage = tempfile::tempdir_in(&packages)?;
            let manifest = package::copy(&source, stage.path())?;
            let id = manifest.id.clone();
            if self.local()?.tools.contains_key(&id) { return Err(conflict("同名外掛已由本機登記；請勿覆蓋原有登記。")); }
            let key = Uuid::new_v4();
            fs::rename(stage.path(), self.directory(key))?;
            let current = Version { key, manifest: Arc::new(manifest) };
            let mut obsolete = None;
            match state.installed.entry(id.clone()) {
                std::collections::btree_map::Entry::Vacant(entry) => { entry.insert(Installed { current, previous: None, enabled_in: BTreeSet::new() }); }
                std::collections::btree_map::Entry::Occupied(mut entry) => {
                    let p = entry.get_mut();
                    if current.manifest.needs_consent(&p.current.manifest) { p.enabled_in.clear(); }
                    obsolete = p.previous.replace(std::mem::replace(&mut p.current, current)).map(|v| v.key);
                }
            }
            Ok((id, obsolete))
        })?;
        if let Some(key) = obsolete { fs::remove_dir_all(self.directory(key))?; }
        Ok(id)
    }
    pub fn remove(&self, id: &str) -> Result<()> {
        let p = self.write(|s| {
            if let Some(p) = s.installed.remove(id) {
                s.exec_overrides.remove(id);
                return Ok(p);
            }
            if self.local()?.tools.contains_key(id) { return Err(conflict("本機登記不由主程式移除。可先在此專案停用，或自行移除 tools.toml 裡的登記。")); }
            Err(unknown())
        })?;
        for key in Some(p.current.key).into_iter().chain(p.previous.map(|p| p.key)) { fs::remove_dir_all(self.directory(key))?; }
        Ok(())
    }
    pub fn rollback(&self, id: &str, revision: &str) -> Result<()> {
        self.write(|s| {
            let p = s.installed.get_mut(id).ok_or_else(unknown)?;
            if p.current.key.to_string() != revision { return Err(stale()); }
            let prev = p.previous.as_mut().ok_or_else(|| conflict("沒有可還原的上一版。"))?;
            if prev.manifest.needs_consent(&p.current.manifest) { p.enabled_in.clear(); }
            std::mem::swap(&mut p.current, prev);
            Ok(())
        })
    }
    pub fn enable(&self, id: &str, enabled: bool, revision: &str) -> Result<()> {
        self.write(|s| {
            if let Some(p) = s.installed.get_mut(id) {
                if p.current.key.to_string() != revision { return Err(stale()); }
                if enabled { p.enabled_in.insert(self.root.clone()); } else { p.enabled_in.remove(&self.root); }
            } else {
                let local = self.local()?;
                if registered_key(local.tools.get(id).ok_or_else(unknown)?) != revision { return Err(stale()); }
                let disabled = s.disabled_local.entry(id.to_owned()).or_default();
                if enabled { disabled.remove(&self.root); } else { disabled.insert(self.root.clone()); }
            }
            Ok(())
        })
    }
    pub fn list(&self, recommendations: &[String]) -> Result<(Vec<PluginInfo>, Option<String>)> {
        let s = self.packages()?;
        let local = self.local();
        let mut list = Vec::with_capacity(s.installed.len() + local.as_ref().map_or(0, |l| l.tools.len()));
        let search_path = env::var_os("PATH");
        for (id, p) in &s.installed {
            let m = &p.current.manifest;
            list.push(PluginInfo { id: id.clone(), name: m.name.clone(), description: m.description.clone(), author: Some(m.author.clone()), author_verified: false,
                version: Some(m.version.clone()), source_url: m.source_url.clone(), source: Source::Package, extensions: m.extensions.clone(), permissions: m.permissions.clone(), revision: p.current.key.to_string(), previous_version: p.previous.as_ref().map(|v| v.manifest.version.clone()), enabled: p.enabled_in.contains(&self.root), recommended: recommendations.contains(id),
                programs: p.programs(id, &s, &self.root, search_path.as_deref()) });
        }
        let warning = match local {
            Ok(l) => {
                for (id, p) in &l.tools {
                    if s.installed.contains_key(id) { continue; }
                    list.push(PluginInfo { id: id.clone(), name: format!("本機判讀工具（{id}）"), description: "提供本機登記的判讀模型與設定。".into(), author: None, author_verified: false, version: None, source: Source::LocalRegistration, source_url: None, extensions: vec![Extension { point: Point::Judge, version: 1 }], permissions: vec![], revision: registered_key(p), previous_version: None, recommended: recommendations.contains(id), enabled: !s.disabled_local.get(id).is_some_and(|d| d.contains(&self.root)), programs: vec![] });
                }
                l.warning.map(str::to_owned)
            }
            Err(e) => Some(e.to_string()),
        };
        list.sort_unstable_by(|a,b| a.id.cmp(&b.id));
        Ok((list, warning))
    }
    pub fn sections<T: Clone>(&self, point: Point, section: impl Fn(&Manifest) -> Option<&T>) -> Result<Vec<(String, String, T)>> {
        let s = self.packages()?;
        Ok(s.installed.iter().filter(|(_, p)| p.enabled_in.contains(&self.root) && p.current.manifest.has_point(point))
            .filter_map(|(id, p)| Some((id.clone(), p.current.key.to_string(), section(&p.current.manifest)?.clone()))).collect())
    }
    pub fn judges(&self) -> Result<Vec<String>> {
        let s = self.packages()?;
        let mut ids: Vec<_> = s.installed.iter().filter(|(_,p)| p.enabled_in.contains(&self.root) && p.current.manifest.has_point(Point::Judge)).map(|(id,_)| id.clone()).collect();
        if let Ok(local) = self.local() { ids.extend(local.tools.keys().filter(|id| !s.installed.contains_key(*id) && !s.disabled_local.get(*id).is_some_and(|p| p.contains(&self.root))).cloned()); }
        ids.sort_unstable();
        Ok(ids)
    }
    pub fn permits(&self, program: &Program) -> Result<bool> {
        let state = self.packages()?;
        if let Some(p) = state.installed.get(&program.id) {
            return Ok(p.enabled_in.contains(&self.root) && Uuid::try_parse(&program.revision).ok() == Some(p.current.key));
        }
        if program.package.is_some() || state.disabled_local.get(&program.id).is_some_and(|d| d.contains(&self.root)) {
            return Ok(false);
        }
        Ok(self.local()?.tools.get(&program.id).is_some_and(|p| p.path == program.path && p.timeout_ms == program.timeout_ms))
    }
    pub fn set_exec_override(&self, id: &str, target: &str, path: &Path) -> Result<()> {
        self.write(|state| {
            state.installed.get(id).ok_or_else(unknown)?.require_exec(target)?;
            if exec::executable_outside(&self.root, path).is_none() {
                return Err(invalid(format!("請為 {target} 選擇專案外可執行檔的完整路徑。")));
            }
            state.exec_overrides.entry(id.to_owned()).or_default().insert(target.to_owned(), path.to_owned());
            Ok(())
        })
    }

    pub fn clear_exec_override(&self, id: &str, target: &str) -> Result<()> {
        self.write(|state| {
            if !state.installed.contains_key(id) { return Err(unknown()); }
            if let Some(paths) = state.exec_overrides.get_mut(id) {
                paths.remove(target);
                if paths.is_empty() { state.exec_overrides.remove(id); }
            }
            Ok(())
        })
    }

    pub fn resolve_exec(&self, id: &str, target: &str) -> Result<PathBuf> {
        self.resolve_exec_with_path(id, target, env::var_os("PATH").as_deref())
    }

    fn resolve_exec_with_path(&self, id: &str, target: &str, path: Option<&OsStr>) -> Result<PathBuf> {
        let state = self.packages()?;
        let plugin = state.installed.get(id).ok_or_else(unknown)?;
        plugin.require_enabled(&self.root)?;
        plugin.require_exec(target)?;
        exec::resolve(&self.root, target, state.override_for(id, target), path)
    }

    pub fn resolve(&self, id: &str) -> Result<Program> {
        Ok(self.resolve_point(id, Point::Judge, &CapabilitySet::new())?.program)
    }

    pub fn resolve_point(&self, id: &str, point: Point, host: &CapabilitySet) -> Result<PointProgram> {
        let s = self.packages()?;
        let mut exec_paths = BTreeMap::new();
        if let Some(p) = s.installed.get(id) {
            p.require_enabled(&self.root)?;
            let m = &p.current.manifest;
            let capabilities = m.check_runnable(point, host)?;
            let dir = self.directory(p.current.key);
            let file = m.program.as_ref().ok_or_else(|| {
                if point == Point::Judge {
                    invalid("外掛缺少判讀程式。")
                } else {
                    invalid(format!("外掛缺少 {} 功能要執行的程式，請向作者索取完整資料。", point.as_str()))
                }
            })?;
            let mut missing_exec = Vec::new();
            let search_path = env::var_os("PATH");
            for target in m.permissions.iter().filter(|p| p.kind == PermissionKind::Exec).map(|p| &p.target) {
                match exec::locate(&self.root, target, s.override_for(id, target), search_path.as_deref())? {
                    Some(resolved) => { exec_paths.insert(target.clone(), resolved); }
                    None => missing_exec.push(target.clone()),
                }
            }
            let program = Program {
                id: id.to_owned(), revision: p.current.key.to_string(), path: dir.join(file), timeout_ms: m.timeout_ms,
                package: Some(dir), settings: self.data.join("settings").join(id),
                domains: m.permissions.iter().filter(|p| p.kind == PermissionKind::Network).map(|p| p.target.clone()).collect(),
                reads_items: m.permissions.iter().any(|p| p.kind == PermissionKind::Read),
            };
            return Ok(PointProgram { program, point, manifest: Some(m.clone()), capabilities, exec_paths, missing_exec });
        }
        let l = self.local()?;
        let p = l.tools.get(id).ok_or_else(unknown)?;
        if s.disabled_local.get(id).is_some_and(|d| d.contains(&self.root)) { return Err(disabled()); }
        if point != Point::Judge { return Err(invalid("本機登記的工具只提供判讀功能，請選擇其他外掛。")); }
        let program = Program { id: id.to_owned(), revision: registered_key(p), path: p.path.clone(), timeout_ms: p.timeout_ms,
            package: None, settings: self.legacy_file.parent().expect("registration directory").to_owned(), domains: Arc::default(), reads_items: true };
        Ok(PointProgram { program, point, manifest: None, capabilities: NegotiatedCapabilities::default(), exec_paths, missing_exec: Vec::new() })
    }
}

#[cfg(test)]
mod tests;
