mod exec;
mod legacy;
mod manifest;
mod package;
mod sections;
pub use package::{bundled_packages, bundled_packages_for};
pub use manifest::{CapabilitySet, Extension, Lifecycle, Manifest, NegotiatedCapabilities, Permission, PermissionKind, Point, MODEL_SOURCES, negotiate_capabilities, valid_id};
pub use sections::{AssistantSection, CheckCategory, CheckSection, ExtractorOutput, ExtractorSection, FileAction, FileActionSection, ImporterSection, ImporterSourceKind, JudgeModality, JudgeSection, MountPoint, PanelSection, PreviewerSection, RenderMode, WorkbenchSection};
use crate::{error::{conflict, invalid, missing}, thumbs::cache::ensure_outside};
use anyhow::{Context, Result};
use legacy::Legacy;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::{BTreeMap, BTreeSet}, env, ffi::OsStr, fs::{self, File}, io::{ErrorKind, Write}, path::{Path, PathBuf}, sync::{Arc, Mutex}};
use uuid::Uuid;

#[derive(Clone, Deserialize, Serialize)]
#[serde(try_from = "StoredVersion", into = "StoredVersion")]
struct Version {
    key: Uuid,
    manifest: Arc<Manifest>,
    manifest_source: Option<String>,
    #[cfg(not(target_os = "linux"))]
    bundled: bool,
}

#[derive(Deserialize, Serialize)]
struct StoredVersion {
    key: Uuid,
    manifest: StoredManifest,
    #[cfg(not(target_os = "linux"))]
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    bundled: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(untagged)]
enum StoredManifest {
    Toml(String),
    Legacy(Arc<Manifest>),
}

impl TryFrom<StoredVersion> for Version {
    type Error = toml::de::Error;

    fn try_from(stored: StoredVersion) -> std::result::Result<Self, Self::Error> {
        let (manifest, manifest_source) = match stored.manifest {
            StoredManifest::Toml(source) => (Arc::new(toml::from_str(&source)?), Some(source)),
            StoredManifest::Legacy(manifest) => (manifest, None),
        };
        Ok(Self { key: stored.key, manifest, manifest_source, #[cfg(not(target_os = "linux"))] bundled: stored.bundled })
    }
}

impl From<Version> for StoredVersion {
    fn from(version: Version) -> Self {
        let manifest = version.manifest_source.map_or_else(|| StoredManifest::Legacy(version.manifest), StoredManifest::Toml);
        Self { key: version.key, manifest, #[cfg(not(target_os = "linux"))] bundled: version.bundled }
    }
}
#[derive(Deserialize, Serialize)]
struct Installed {
    current: Version,
    previous: Option<Version>,
    enabled_in: BTreeSet<PathBuf>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    approved_permissions: Option<BTreeSet<String>>,
}
#[derive(Default, Deserialize, Serialize)]
struct Inventory {
    installed: BTreeMap<String, Installed>,
    disabled_local: BTreeMap<String, BTreeSet<PathBuf>>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    exec_overrides: BTreeMap<String, BTreeMap<String, PathBuf>>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    sources: BTreeMap<String, BTreeMap<String, String>>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    removed_sources: BTreeMap<String, BTreeMap<String, String>>,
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
    pub permissions_approved: bool,
    pub revision: String,
    pub previous_version: Option<String>,
    pub recommended: bool,
    pub enabled: bool,
    pub programs: Vec<ProgramStatus>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub writable_dirs: Vec<PathBuf>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub sources: Vec<String>,
}
#[derive(Clone, Serialize)]
pub struct AssistantInfo {
    pub plugin: String,
    pub revision: String,
    pub label: String,
    #[serde(skip)]
    pub idle_timeout_sec: u16,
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
    pub bundled_path: Option<PathBuf>,
    pub accepts_locale: bool,
    pub settings: PathBuf,
    pub domains: Arc<[String]>,
    pub endpoints: Arc<[String]>,
    pub reads_items: bool,
    pub writable_dirs: Arc<[PathBuf]>,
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
        let stamp = match crate::identity::Identity::path(path) {
            Ok(m) => m.stamp(),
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
        Ok(f) => serde_json::from_reader(f).context(crate::tr!("plugins.mod.inventory_invalid")),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(Inventory::default()),
        Err(e) => Err(e).context(crate::tr!("plugins.mod.inventory_read")),
    }
}
fn registered_key(p: &legacy::Entry) -> String {
    let mut hash = Sha256::new();
    hash.update(p.path.as_os_str().as_encoded_bytes());
    hash.update(p.timeout_ms.to_le_bytes());
    if p.customized() {
        hash.update(serde_json::to_vec(&(&p.points, &p.label, &p.writable_state_dirs)).expect("registration"));
    }
    hex::encode(hash.finalize())
}
fn real(path: &Path) -> PathBuf { path.canonicalize().unwrap_or_else(|_| path.to_owned()) }
fn local_name(id: &str, p: &legacy::Entry) -> (String, String) {
    let judge = p.has(Point::Judge);
    let name = p.label.clone().unwrap_or_else(|| if judge && !p.has(Point::Assistant) { crate::tr!("plugins.mod.local_judge_name", id = id) } else { crate::tr!("plugins.mod.local_tool_name", id = id) });
    let description = match (judge, p.has(Point::Assistant)) {
        (true, true) => crate::tr!("plugins.mod.local_both_description"),
        (false, true) => crate::tr!("plugins.mod.local_assistant_description"),
        _ => crate::tr!("plugins.mod.local_judge_description"),
    };
    (name, description)
}
fn unknown() -> anyhow::Error { missing(crate::tr!("plugins.mod.unknown")) }
fn stale() -> anyhow::Error { conflict(crate::tr!("plugins.mod.stale")) }
fn disabled() -> anyhow::Error { conflict(crate::tr!("plugins.mod.disabled")) }
fn authority(origin: &str) -> Option<&str> { origin.split_once("://").map(|(_, a)| a) }
fn ipv6_host(address: std::net::Ipv6Addr) -> String {
    let parts = address.segments();
    let (mut best, mut run) = ((0, 0), (0, 0));
    for (i, part) in parts.iter().enumerate() {
        run = if *part == 0 { (if run.1 == 0 { i } else { run.0 }, run.1 + 1) } else { (0, 0) };
        if run.1 > best.1 { best = run; }
    }
    let hex = |range: &[u16]| range.iter().map(|p| format!("{p:x}")).collect::<Vec<_>>().join(":");
    if best.1 < 2 { return format!("[{}]", hex(&parts)); }
    format!("[{}::{}]", hex(&parts[..best.0]), hex(&parts[best.0 + best.1..]))
}
pub fn source_origin(base: &str) -> Result<String> {
    let bad = || invalid(crate::tr!("plugins.mod.source_url"));
    if base.len() > 512 || base.chars().any(|c| c.is_control() || c.is_whitespace()) { return Err(bad()); }
    let (scheme, rest) = base.split_once("://").ok_or_else(bad)?;
    let scheme = scheme.to_ascii_lowercase();
    let fallback = match scheme.as_str() { "https" => 443, "http" => 80, _ => return Err(bad()) };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    if authority.is_empty() || authority.contains('@') { return Err(bad()); }
    let (host, port) = if let Some(v6) = authority.strip_prefix('[') {
        let (address, tail) = v6.split_once(']').ok_or_else(bad)?;
        let address = address.parse::<std::net::Ipv6Addr>().map_err(|_| bad())?;
        if !tail.is_empty() && !tail.starts_with(':') { return Err(bad()); }
        (ipv6_host(address), tail.strip_prefix(':'))
    } else {
        let (host, port) = authority.rsplit_once(':').map_or((authority, None), |(h, p)| (h, Some(p)));
        if !manifest::domain(host) { return Err(bad()); }
        let numeric = host.rsplit('.').next().is_some_and(|last| last.starts_with(|c: char| c.is_ascii_digit()));
        let host = match host.parse::<std::net::Ipv4Addr>() { Ok(ip) => ip.to_string(), Err(_) if numeric => return Err(bad()), Err(_) => host.to_ascii_lowercase() };
        (host, port)
    };
    let port = match port { None => fallback, Some(p) => p.parse::<u16>().ok().filter(|n| *n > 0).ok_or_else(bad)? };
    Ok(format!("{scheme}://{host}:{port}"))
}

fn permissions_fingerprint(manifest: &Manifest) -> String {
    let mut permissions: Vec<_> = manifest.permissions.iter().map(|permission| {
        let target = crate::i18n::LOCALES.map(|locale| permission.target.get_in(locale));
        let purpose = crate::i18n::LOCALES.map(|locale| permission.purpose.get_in(locale));
        serde_json::to_string(&(permission.kind, target, purpose)).expect("permission")
    }).collect();
    permissions.sort_unstable();
    hex::encode(Sha256::digest(serde_json::to_vec(&permissions).expect("permissions")))
}

impl Installed {
    fn permissions_approved(&self) -> bool {
        self.approved_permissions.as_ref().map_or(!self.enabled_in.is_empty(), |approved| {
            approved.contains(&permissions_fingerprint(&self.current.manifest))
        })
    }

    fn migrate_approvals(&mut self) {
        if self.approved_permissions.is_none() {
            let mut approved = BTreeSet::new();
            if !self.enabled_in.is_empty() { approved.insert(permissions_fingerprint(&self.current.manifest)); }
            self.approved_permissions = Some(approved);
        }
    }

    fn require_enabled(&self, root: &Path) -> Result<()> {
        if self.enabled_in.contains(root) { Ok(()) } else { Err(disabled()) }
    }

    fn require_exec(&self, target: &str) -> Result<()> {
        if self.current.manifest.permissions.iter().any(|p| p.kind == PermissionKind::Exec && p.technical_target() == Some(target)) {
            Ok(())
        } else {
            Err(invalid(crate::tr!("plugins.mod.missing_exec_permission", target = format_args!("{target:?}"))))
        }
    }

    fn programs(&self, id: &str, state: &Inventory, root: &Path, search_path: Option<&OsStr>) -> Vec<ProgramStatus> {
        self.current.manifest.permissions.iter().filter(|p| p.kind == PermissionKind::Exec).filter_map(|p| {
            let target = p.technical_target()?;
            let custom = state.override_for(id, target);
            let (path, problem) = match exec::locate(root, target, custom, search_path) {
                Ok(Some(found)) => (Some(found), None),
                Ok(None) => (None, Some(crate::tr!("plugins.mod.missing_program", target = target))),
                Err(e) => (custom.map(Path::to_path_buf), Some(e.to_string())),
            };
            Some(ProgramStatus { name: target.to_owned(), purpose: p.purpose.get().to_owned(), path, custom: custom.is_some(), problem })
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
        let data = crate::platform::data_dir().context(crate::tr!("plugins.mod.no_home"))?.join("plugins");
        #[cfg(target_os = "linux")]
        let config = std::env::home_dir().filter(|p| p.is_absolute()).context(crate::tr!("plugins.mod.no_home"))?.join(".config/repograph");
        #[cfg(not(target_os = "linux"))]
        let config = crate::platform::config_dir().context(crate::tr!("plugins.mod.no_home"))?;
        Ok(Self { root: root.canonicalize()?, file: data.join("registry.json"), data, legacy_file: config.join("tools.toml"), cached: Default::default(), registered: Default::default() })
    }
    fn packages(&self) -> Result<Arc<Inventory>> {
        self.cached.load(&self.file, |file| {
            ensure_outside(&self.root, file).context(crate::tr!("plugins.mod.inventory_outside"))?;
            inventory(file)
        })
    }
    fn local(&self) -> Result<Arc<Legacy>> {
        self.registered.load(&self.legacy_file, |file| {
            ensure_outside(&self.root, file).context(crate::tr!("plugins.mod.registration_outside"))?;
            Legacy::read(file)
        })
    }
    pub fn installable_bundles<'a>(&self, bundles: &'a [(PathBuf, Manifest)]) -> impl Iterator<Item = &'a (PathBuf, Manifest)> {
        let registrations = (!bundles.is_empty()).then(|| self.local().ok()).flatten();
        bundles.iter().filter(move |(_, m)| registrations.as_ref().is_some_and(|local| !local.tools.contains_key(&m.id)))
    }
    fn directory(&self, key: Uuid) -> PathBuf { self.data.join("packages").join(key.to_string()) }
    fn write<T>(&self, change: impl FnOnce(&mut Inventory) -> Result<T>) -> Result<T> {
        ensure_outside(&self.root, &self.data).context(crate::tr!("plugins.mod.package_outside"))?;
        ensure_outside(&self.root, &self.file).context(crate::tr!("plugins.mod.inventory_outside"))?;
        ensure_outside(&self.root, &self.data.join("packages")).context(crate::tr!("plugins.mod.package_outside"))?;
        fs::create_dir_all(&self.data)?;
        let _lock = crate::platform_fs::lock_dir(&crate::platform_fs::open_dir(&self.data)?, false)?;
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
        let _lock = crate::platform_fs::lock_dir(&crate::platform_fs::open_dir(&self.data)?, true)?;
        let state = self.packages()?;
        if let Some(p) = state.installed.get(id) {
            p.require_enabled(&self.root)?;
            if Uuid::try_parse(revision).ok() != Some(p.current.key) { return Err(stale()); }
        } else {
            let local = self.local()?;
            let p = local.tools.get(id).ok_or_else(unknown)?;
            if state.disabled_local.get(id).is_some_and(|d| d.contains(&self.root)) { return Err(disabled()); }
            if registered_key(p) != revision { return Err(stale()); }
        }
        use_grant()
    }
    pub fn install(&self, source: &Path) -> Result<String> {
        if !source.is_absolute() { return Err(invalid(crate::tr!("plugins.mod.absolute_source"))); }
        let source = source.canonicalize().map_err(|_| invalid(crate::tr!("plugins.mod.missing_folder")))?;
        let (id, obsolete) = self.write(|state| {
            let packages = self.data.join("packages");
            fs::create_dir_all(&packages)?;
            let installed = packages.canonicalize()?;
            if installed.starts_with(&source) || source.starts_with(&installed) { return Err(invalid(crate::tr!("plugins.mod.separate_source"))); }
            let stage = tempfile::tempdir_in(&packages)?;
            let (manifest, manifest_source) = package::copy(&source, stage.path())?;
            let id = manifest.id.clone();
            if self.local()?.tools.contains_key(&id) { return Err(conflict(crate::tr!("plugins.mod.registration_conflict"))); }
            let key = Uuid::new_v4();
            fs::rename(stage.path(), self.directory(key))?;
            #[cfg(not(target_os = "linux"))]
            let bundled = bundled_packages_for(&self.root).into_iter().any(|(path, found)| path == source && found == manifest);
            let current = Version { key, manifest: Arc::new(manifest), manifest_source: Some(manifest_source), #[cfg(not(target_os = "linux"))] bundled };
            let mut obsolete = None;
            match state.installed.entry(id.clone()) {
                std::collections::btree_map::Entry::Vacant(entry) => { entry.insert(Installed { current, previous: None, enabled_in: BTreeSet::new(), approved_permissions: Some(BTreeSet::new()) }); }
                std::collections::btree_map::Entry::Occupied(mut entry) => {
                    let p = entry.get_mut();
                    p.migrate_approvals();
                    if current.manifest.needs_consent(&p.current.manifest)
                        || !p.approved_permissions.as_ref().expect("approval").contains(&permissions_fingerprint(&current.manifest)) {
                        p.enabled_in.clear();
                    }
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
                s.sources.remove(id);
                s.removed_sources.remove(id);
                return Ok(p);
            }
            if self.local()?.tools.contains_key(id) { return Err(conflict(crate::tr!("plugins.mod.remove_registration"))); }
            Err(unknown())
        })?;
        for key in Some(p.current.key).into_iter().chain(p.previous.map(|p| p.key)) { fs::remove_dir_all(self.directory(key))?; }
        Ok(())
    }
    pub fn rollback(&self, id: &str, revision: &str) -> Result<()> {
        self.write(|s| {
            let p = s.installed.get_mut(id).ok_or_else(unknown)?;
            if p.current.key.to_string() != revision { return Err(stale()); }
            p.migrate_approvals();
            let prev = p.previous.as_ref().ok_or_else(|| conflict(crate::tr!("plugins.mod.no_rollback")))?;
            if prev.manifest.needs_consent(&p.current.manifest)
                || !p.approved_permissions.as_ref().expect("approval").contains(&permissions_fingerprint(&prev.manifest)) {
                p.enabled_in.clear();
            }
            std::mem::swap(&mut p.current, p.previous.as_mut().expect("previous"));
            Ok(())
        })
    }
    pub fn enable(&self, id: &str, enabled: bool, revision: &str) -> Result<()> {
        self.write(|s| {
            if let Some(p) = s.installed.get_mut(id) {
                if p.current.key.to_string() != revision { return Err(stale()); }
                p.migrate_approvals();
                if enabled {
                    p.approved_permissions.as_mut().expect("approval").insert(permissions_fingerprint(&p.current.manifest));
                    p.enabled_in.insert(self.root.clone());
                } else { p.enabled_in.remove(&self.root); }
            } else {
                let local = self.local()?;
                if registered_key(local.tools.get(id).ok_or_else(unknown)?) != revision { return Err(stale()); }
                let disabled = s.disabled_local.entry(id.to_owned()).or_default();
                if enabled { disabled.remove(&self.root); } else { disabled.insert(self.root.clone()); }
            }
            Ok(())
        })
    }
    fn sourced<'a>(s: &'a mut Inventory, id: &str) -> Result<&'a mut BTreeMap<String, String>> {
        let p = s.installed.get(id).ok_or_else(unknown)?;
        if !p.current.manifest.accepts_sources() { return Err(invalid(crate::tr!("plugins.mod.no_model_source"))); }
        Ok(s.sources.entry(id.to_owned()).or_default())
    }
    pub fn source_bindings(&self, id: &str) -> Result<BTreeMap<String, String>> {
        let s = self.packages()?;
        let p = s.installed.get(id).ok_or_else(unknown)?;
        if !p.current.manifest.accepts_sources() { return Err(invalid(crate::tr!("plugins.mod.no_model_source"))); }
        Ok(s.sources.get(id).cloned().unwrap_or_default())
    }
    pub fn bind_source(&self, id: &str, source: &str, origin: &str) -> Result<()> {
        self.write(|s| {
            Self::sourced(s, id)?.insert(source.to_owned(), origin.to_owned());
            if let Some(removed) = s.removed_sources.get_mut(id) { removed.remove(source); }
            Ok(())
        })
    }
    pub fn replace_source_binding(&self, id: &str, source: &str, origin: Option<&str>) -> Result<Option<String>> {
        self.write(|state| {
            let bindings = Self::sourced(state, id)?;
            Ok(if let Some(origin) = origin { bindings.insert(source.to_owned(), origin.to_owned()) } else { bindings.remove(source) })
        })
    }
    pub fn unbind_source(&self, id: &str, source: &str) -> Result<()> {
        self.write(|s| {
            if let Some(origin) = s.sources.get_mut(id).and_then(|bound| bound.remove(source)) {
                s.removed_sources.entry(id.to_owned()).or_default().insert(source.to_owned(), origin);
            }
            Ok(())
        })
    }
    pub fn rebind_source(&self, id: &str, source: &str) -> Result<bool> {
        self.write(|s| {
            if s.sources.get(id).is_some_and(|bound| bound.contains_key(source)) { return Err(conflict(crate::tr!("plugins.mod.source_conflict"))); }
            let Some(origin) = s.removed_sources.get(id).and_then(|removed| removed.get(source)).cloned() else { return Ok(false) };
            Self::sourced(s, id)?.insert(source.to_owned(), origin);
            if let Some(removed) = s.removed_sources.get_mut(id) { removed.remove(source); }
            Ok(true)
        })
    }
    pub fn list(&self, recommendations: &[String]) -> Result<(Vec<PluginInfo>, Option<String>)> {
        let s = self.packages()?;
        let local = self.local();
        let mut list = Vec::with_capacity(s.installed.len() + local.as_ref().map_or(0, |l| l.tools.len()));
        let search_path = env::var_os("PATH");
        for (id, p) in &s.installed {
            let m = &p.current.manifest;
            list.push(PluginInfo { id: id.clone(), name: m.name.get().to_owned(), description: m.description.get().to_owned(), author: Some(m.author.clone()), author_verified: false,
                version: Some(m.version.clone()), source_url: m.source_url.clone(), source: Source::Package, extensions: m.extensions.clone(), permissions: m.permissions.clone(), permissions_approved: p.permissions_approved(), revision: p.current.key.to_string(), previous_version: p.previous.as_ref().map(|v| v.manifest.version.clone()), enabled: p.enabled_in.contains(&self.root), recommended: recommendations.contains(id),
                programs: p.programs(id, &s, &self.root, search_path.as_deref()), writable_dirs: vec![], sources: s.sources.get(id).into_iter().flat_map(|o| o.values()).cloned().collect::<BTreeSet<_>>().into_iter().collect() });
        }
        let warning = match local {
            Ok(l) => {
                for (id, p) in &l.tools {
                    if s.installed.contains_key(id) { continue; }
                    let (name, description) = local_name(id, p);
                    let extensions = [Point::Judge, Point::Assistant].into_iter().filter(|point| p.has(*point)).map(|point| Extension { point, version: 1, commands: if point == Point::Judge { vec!["rehome".into()] } else { vec![] } }).collect();
                    list.push(PluginInfo { id: id.clone(), name, description, author: None, author_verified: false, version: None, source: Source::LocalRegistration, source_url: None, extensions, permissions: vec![], permissions_approved: true, revision: registered_key(p), previous_version: None, recommended: recommendations.contains(id), enabled: !s.disabled_local.get(id).is_some_and(|d| d.contains(&self.root)), programs: vec![], writable_dirs: p.writable_state_dirs.clone(), sources: vec![] });
                }
                l.invalid_entries.then(|| crate::tr!("plugins.legacy.invalid"))
            }
            Err(e) => Some(e.to_string()),
        };
        list.sort_unstable_by(|a,b| a.id.cmp(&b.id));
        Ok((list, warning))
    }
    pub fn visit_packages(&self, mut visit: impl FnMut(&Manifest, Uuid, bool)) -> Result<()> {
        for p in self.packages()?.installed.values() {
            visit(&p.current.manifest, p.current.key, p.enabled_in.contains(&self.root));
        }
        Ok(())
    }
    pub fn sections<T: Clone>(&self, point: Point, section: impl Fn(&Manifest) -> Option<&T>) -> Result<Vec<(String, String, T)>> {
        let s = self.packages()?;
        Ok(s.installed.iter().filter(|(_, p)| p.enabled_in.contains(&self.root) && p.current.manifest.has_point(point))
            .filter_map(|(id, p)| Some((id.clone(), p.current.key.to_string(), section(&p.current.manifest)?.clone()))).collect())
    }
    pub fn judges(&self) -> Result<Vec<String>> {
        let s = self.packages()?;
        let mut ids: Vec<_> = s.installed.iter().filter(|(_,p)| p.enabled_in.contains(&self.root) && p.current.manifest.has_point(Point::Judge)).map(|(id,_)| id.clone()).collect();
        if let Ok(local) = self.local() { ids.extend(local.tools.iter().filter(|(id, p)| p.has(Point::Judge) && !s.installed.contains_key(*id) && !s.disabled_local.get(*id).is_some_and(|d| d.contains(&self.root))).map(|(id, _)| id.clone())); }
        ids.sort_unstable();
        Ok(ids)
    }
    pub fn assistants(&self) -> Result<Vec<AssistantInfo>> {
        const IDLE: u16 = 600;
        let s = self.packages()?;
        let mut list: Vec<_> = s.installed.iter().filter(|(_, p)| p.enabled_in.contains(&self.root) && p.current.manifest.has_point(Point::Assistant)).map(|(id, p)| {
            let m = &p.current.manifest;
            AssistantInfo { plugin: id.clone(), revision: p.current.key.to_string(), label: m.assistant.as_ref().map_or(&m.name, |a| &a.label).get().to_owned(),
                idle_timeout_sec: m.assistant.as_ref().and_then(|a| a.idle_timeout_sec).unwrap_or(IDLE) }
        }).collect();
        if let Ok(local) = self.local() {
            list.extend(local.tools.iter().filter(|(id, p)| p.has(Point::Assistant) && !s.installed.contains_key(*id) && !s.disabled_local.get(*id).is_some_and(|d| d.contains(&self.root)))
                .map(|(id, p)| AssistantInfo { plugin: id.clone(), revision: registered_key(p), label: p.label.clone().unwrap_or_else(|| crate::tr!("plugins.mod.local_assistant_name", id = id)), idle_timeout_sec: IDLE }));
        }
        list.sort_unstable_by(|a, b| a.plugin.cmp(&b.plugin));
        Ok(list)
    }
    pub fn runtime_dir(&self, id: &str) -> PathBuf { self.data.join("runtime").join(id) }
    pub fn permits(&self, program: &Program) -> Result<bool> {
        let state = self.packages()?;
        if let Some(p) = state.installed.get(&program.id) {
            return Ok(p.enabled_in.contains(&self.root) && Uuid::try_parse(&program.revision).ok() == Some(p.current.key));
        }
        if program.package.is_some() || state.disabled_local.get(&program.id).is_some_and(|d| d.contains(&self.root)) {
            return Ok(false);
        }
        Ok(self.local()?.tools.get(&program.id).is_some_and(|p| p.path == program.path && registered_key(p) == program.revision))
    }
    fn state_dirs(&self, p: &legacy::Entry) -> Result<Vec<PathBuf>> {
        let home = real(&std::env::home_dir().filter(|h| h.is_absolute()).context(crate::tr!("plugins.mod.no_home"))?);
        let fenced = [self.root.clone(), real(self.legacy_file.parent().expect("registration directory")), real(&self.data)];
        p.writable_state_dirs.iter().map(|dir| {
            let dir = dir.canonicalize().ok().filter(|d| d.is_dir())
                .ok_or_else(|| invalid(crate::tr!("plugins.mod.missing_writable", path = dir.display())))?;
            let overlaps = fenced.iter().any(|f| dir.starts_with(f) || f.starts_with(&dir));
            if dir == home || !dir.starts_with(&home) || dir.parent().is_none() || overlaps {
                return Err(invalid(crate::tr!("plugins.mod.invalid_writable", path = dir.display())));
            }
            Ok(dir)
        }).collect()
    }
    pub fn set_exec_override(&self, id: &str, target: &str, path: &Path) -> Result<()> {
        self.write(|state| {
            state.installed.get(id).ok_or_else(unknown)?.require_exec(target)?;
            if exec::executable_outside(&self.root, path).is_none() {
                return Err(invalid(crate::tr!("plugins.mod.exec_override_path", target = target)));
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

    pub fn resolve_tool(&self, id: &str) -> Result<(Program, Point)> {
        let state = self.packages()?;
        let installed = state.installed.contains_key(id);
        let local_assistant = !installed && self.local()?.tools.get(id).is_some_and(|entry| entry.has(Point::Assistant) && !entry.has(Point::Judge));
        #[cfg(target_os = "linux")]
        let bundled_assistant = false;
        #[cfg(not(target_os = "linux"))]
        let bundled_assistant = state.installed.get(id).is_some_and(|p| p.current.manifest.has_point(Point::Assistant) && !p.current.manifest.has_point(Point::Judge));
        let point = if local_assistant || bundled_assistant { Point::Assistant } else { Point::Judge };
        self.resolve_point(id, point, &CapabilitySet::new()).map(|resolved| (resolved.program, point))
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
                    invalid(crate::tr!("plugins.mod.no_judge_program"))
                } else {
                    invalid(crate::tr!("plugins.mod.no_point_program", point = point.as_str()))
                }
            })?;
            let mut missing_exec = Vec::new();
            let search_path = env::var_os("PATH");
            for target in m.permissions.iter().filter(|p| p.kind == PermissionKind::Exec).filter_map(Permission::technical_target) {
                match exec::locate(&self.root, target, s.override_for(id, target), search_path.as_deref())? {
                    Some(resolved) => { exec_paths.insert(target.to_owned(), resolved); }
                    None => missing_exec.push(target.to_owned()),
                }
            }
            #[cfg(target_os = "linux")]
            let bundled_path = None;
            #[cfg(not(target_os = "linux"))]
            let bundled_path = if p.current.bundled {
                bundled_packages_for(&self.root).into_iter().find_map(|(path, current)| (current == **m).then(|| path.join(file)))
            } else { None };
            let program = Program {
                id: id.to_owned(), revision: p.current.key.to_string(), path: dir.join(file), timeout_ms: m.timeout_ms,
                package: Some(dir), bundled_path, settings: self.data.join("settings").join(id),
                accepts_locale: !(id == "decisions" && m.version == "1.4" && m.name.plain().is_some()),
                domains: m.declared_domains().map(str::to_owned).collect(),
                endpoints: if m.accepts_sources() { s.sources.get(id).into_iter().flat_map(|o| o.values()).filter_map(|o| authority(o)).map(str::to_owned).collect::<BTreeSet<_>>().into_iter().collect() } else { Arc::default() },
                reads_items: m.permissions.iter().any(|p| p.kind == PermissionKind::Read), writable_dirs: Arc::default(),
            };
            return Ok(PointProgram { program, point, manifest: Some(m.clone()), capabilities, exec_paths, missing_exec });
        }
        let l = self.local()?;
        let p = l.tools.get(id).ok_or_else(unknown)?;
        if s.disabled_local.get(id).is_some_and(|d| d.contains(&self.root)) { return Err(disabled()); }
        if !p.has(point) {
            return Err(if point == Point::Judge { invalid(crate::tr!("plugins.mod.registered_no_judge")) } else { invalid(crate::tr!("plugins.mod.registered_no_point", point = point.as_str())) });
        }
        point.ensure_runnable()?;
        let writable_dirs = self.state_dirs(p)?.into();
        let program = Program { id: id.to_owned(), revision: registered_key(p), path: p.path.clone(), timeout_ms: p.timeout_ms,
            accepts_locale: true,
            package: None, bundled_path: None, settings: self.legacy_file.parent().expect("registration directory").to_owned(), domains: Arc::default(), endpoints: Arc::default(), reads_items: true, writable_dirs };
        Ok(PointProgram { program, point, manifest: None, capabilities: NegotiatedCapabilities::default(), exec_paths, missing_exec: Vec::new() })
    }
}

#[cfg(all(test, unix))]
mod tests;
