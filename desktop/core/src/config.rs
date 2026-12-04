use anyhow::{Context, Result};
use chrono::Utc;
use repograph_core::config::Settings;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use uuid::Uuid;

pub const MAX_RECENT_PROJECTS: usize = 12;
const MAX_PREF_KEYS: usize = 64;
const MAX_PREF_KEY_LEN: usize = 128;
const MAX_PREF_VAL_LEN: usize = 4096;
const MAX_HASH_LEN: usize = 512;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LaunchTarget {
    pub root: PathBuf,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub config: Option<PathBuf>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub catalog: Option<PathBuf>,
    #[serde(default)]
    pub read_only: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub judge: Option<String>,
}

impl LaunchTarget {
    pub fn normalized(&self) -> Self {
        Self {
            root: absolutize(&self.root),
            config: self
                .config
                .as_deref()
                .filter(|p| !p.as_os_str().is_empty())
                .map(absolutize),
            catalog: self
                .catalog
                .as_deref()
                .filter(|p| !p.as_os_str().is_empty())
                .map(absolutize),
            read_only: self.read_only,
            judge: self
                .judge
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectProfile {
    pub id: String,
    pub name: String,
    pub root: PathBuf,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub config: Option<PathBuf>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub catalog: Option<PathBuf>,
    #[serde(default)]
    pub read_only: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub judge: Option<String>,
    #[serde(default)]
    pub last_hash: String,
    pub last_opened_at: String,
    #[serde(default)]
    pub catalog_existed: bool,
}

impl ProjectProfile {
    pub fn target(&self) -> LaunchTarget {
        LaunchTarget {
            root: self.root.clone(),
            config: self.config.clone(),
            catalog: self.catalog.clone(),
            read_only: self.read_only,
            judge: self.judge.clone(),
        }
    }

    pub fn matches_target(&self, target: &LaunchTarget) -> bool {
        let t = target.normalized();
        absolutize(&self.root) == t.root
            && self.config.as_deref().map(absolutize) == t.config
            && self.catalog.as_deref().map(absolutize) == t.catalog
            && self.read_only == t.read_only
            && self.judge == t.judge
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IssueKind {
    RootMissing,
    ConfigMissing,
    CatalogParentMissing,
    CatalogMissing,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AvailabilityIssue {
    pub kind: IssueKind,
    pub path: String,
    pub label: String,
    pub detail: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct DesktopState {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_project_id: Option<String>,
    #[serde(default)]
    pub recent: Vec<ProjectProfile>,
    #[serde(default)]
    pub prefs: BTreeMap<String, String>,
}

fn default_version() -> u32 {
    1
}

impl DesktopState {
    pub fn last_project(&self) -> Option<&ProjectProfile> {
        self.last_project_id
            .as_deref()
            .and_then(|id| self.recent.iter().find(|p| p.id == id))
            .or_else(|| self.recent.first())
    }

    pub fn find_recent(&self, id: &str) -> Option<&ProjectProfile> {
        self.recent.iter().find(|p| p.id == id)
    }

    pub fn record_opened(&mut self, target: &LaunchTarget, name: String) -> ProjectProfile {
        let normalized = target.normalized();
        let now = Utc::now().to_rfc3339();
        let catalog_existed = normalized.catalog.as_deref().is_some_and(Path::is_file);
        let existing_idx = self.recent.iter().position(|p| p.matches_target(&normalized));
        let profile = if let Some(idx) = existing_idx {
            let mut item = self.recent.remove(idx);
            item.name = name;
            item.root = normalized.root;
            item.config = normalized.config;
            item.catalog = normalized.catalog;
            item.read_only = normalized.read_only;
            item.judge = normalized.judge;
            item.last_opened_at = now;
            if catalog_existed {
                item.catalog_existed = true;
            }
            item
        } else {
            ProjectProfile {
                id: Uuid::new_v4().to_string(),
                name,
                root: normalized.root,
                config: normalized.config,
                catalog: normalized.catalog,
                read_only: normalized.read_only,
                judge: normalized.judge,
                last_hash: String::new(),
                last_opened_at: now,
                catalog_existed,
            }
        };
        let id = profile.id.clone();
        self.recent.insert(0, profile.clone());
        self.recent.truncate(MAX_RECENT_PROJECTS);
        self.last_project_id = Some(id);
        profile
    }

    pub fn remove_recent(&mut self, id: &str) -> bool {
        let before = self.recent.len();
        self.recent.retain(|p| p.id != id);
        if self.last_project_id.as_deref() == Some(id) {
            self.last_project_id = self.recent.first().map(|p| p.id.clone());
        }
        self.recent.len() != before
    }

    pub fn relocate_recent(
        &mut self,
        id: &str,
        root: PathBuf,
        config: Option<PathBuf>,
        catalog: Option<PathBuf>,
        read_only: Option<bool>,
    ) -> Option<ProjectProfile> {
        let item = self.recent.iter_mut().find(|p| p.id == id)?;
        item.root = absolutize(&root);
        item.config = config
            .filter(|p| !p.as_os_str().is_empty())
            .map(|p| absolutize(&p));
        item.catalog = catalog
            .filter(|p| !p.as_os_str().is_empty())
            .map(|p| absolutize(&p));
        if let Some(ro) = read_only {
            item.read_only = ro;
        }
        item.catalog_existed = item.catalog.as_deref().is_some_and(Path::is_file);
        item.name = resolve_project_name(&item.root, item.config.as_deref());
        Some(item.clone())
    }

    pub fn set_last_hash(&mut self, profile_id: &str, hash: &str) -> bool {
        let sanitized = sanitize_hash(hash);
        if let Some(item) = self.recent.iter_mut().find(|p| p.id == profile_id)
            && item.last_hash != sanitized
        {
            item.last_hash = sanitized;
            return true;
        }
        false
    }

    pub fn set_pref(&mut self, key: &str, value: Option<String>) -> bool {
        if !is_persisted_pref_key(key) {
            return false;
        }
        match value {
            Some(v) => {
                if v.len() > MAX_PREF_VAL_LEN {
                    return false;
                }
                if !self.prefs.contains_key(key) && self.prefs.len() >= MAX_PREF_KEYS {
                    return false;
                }
                let changed = self.prefs.get(key) != Some(&v);
                if changed {
                    self.prefs.insert(key.to_owned(), v);
                }
                changed
            }
            None => self.prefs.remove(key).is_some(),
        }
    }
}

pub struct DesktopStore {
    path: PathBuf,
}

impl DesktopStore {
    pub fn default_path() -> PathBuf {
        if let Some(xdg) = std::env::var_os("XDG_CONFIG_HOME").filter(|v| !v.is_empty()) {
            return PathBuf::from(xdg).join("repograph").join("desktop-state.json");
        }
        if let Some(home) = std::env::var_os("HOME").filter(|v| !v.is_empty()) {
            return PathBuf::from(home)
                .join(".config")
                .join("repograph")
                .join("desktop-state.json");
        }
        PathBuf::from(".repograph-desktop-state.json")
    }

    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn load(&self) -> DesktopState {
        match fs::read_to_string(&self.path) {
            Ok(text) => serde_json::from_str::<DesktopState>(&text).unwrap_or_default(),
            Err(_) => DesktopState::default(),
        }
    }

    pub fn save(&self, state: &DesktopState) -> Result<()> {
        if let Some(parent) = self.path.parent()
            && !parent.as_os_str().is_empty()
        {
            fs::create_dir_all(parent)
                .with_context(|| format!("create config dir {}", parent.display()))?;
        }
        let bytes = serde_json::to_vec_pretty(state).context("serialize desktop state")?;
        let tmp_name = format!(
            ".{}.tmp-{}",
            self.path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("desktop-state.json"),
            Uuid::new_v4()
        );
        let tmp_path = self.path.with_file_name(tmp_name);
        {
            let mut file = fs::File::create(&tmp_path)
                .with_context(|| format!("create temp state {}", tmp_path.display()))?;
            file.write_all(&bytes)
                .with_context(|| format!("write temp state {}", tmp_path.display()))?;
            file.sync_all()
                .with_context(|| format!("sync temp state {}", tmp_path.display()))?;
        }
        fs::rename(&tmp_path, &self.path).with_context(|| {
            let _ = fs::remove_file(&tmp_path);
            format!("replace desktop state {}", self.path.display())
        })?;
        Ok(())
    }
}

pub fn check_profile_availability(profile: &ProjectProfile) -> Vec<AvailabilityIssue> {
    check_paths(
        &profile.root,
        profile.config.as_deref(),
        profile.catalog.as_deref(),
        profile.catalog_existed,
    )
}

pub fn check_target_availability(target: &LaunchTarget) -> Vec<AvailabilityIssue> {
    check_paths(
        &target.root,
        target.config.as_deref(),
        target.catalog.as_deref(),
        false,
    )
}

fn check_paths(
    root: &Path,
    config: Option<&Path>,
    catalog: Option<&Path>,
    require_catalog_file: bool,
) -> Vec<AvailabilityIssue> {
    let mut issues = Vec::new();
    if !root.is_dir() {
        issues.push(AvailabilityIssue {
            kind: IssueKind::RootMissing,
            path: root.display().to_string(),
            label: "專案資料夾".into(),
            detail: "找不到此專案資料夾，可能是磁碟尚未掛載或路徑已變更。".into(),
        });
    }
    if let Some(cfg) = config
        && !cfg.is_file()
    {
        issues.push(AvailabilityIssue {
            kind: IssueKind::ConfigMissing,
            path: cfg.display().to_string(),
            label: "外部設定檔".into(),
            detail: "找不到指定的外部 repograph.toml 設定檔。".into(),
        });
    }
    if let Some(cat) = catalog {
        let parent_ok = cat
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .is_none_or(Path::is_dir);
        if !parent_ok {
            issues.push(AvailabilityIssue {
                kind: IssueKind::CatalogParentMissing,
                path: cat.display().to_string(),
                label: "外部清冊目錄".into(),
                detail: "外部清冊所在的目錄目前無法存取，可能是外接或網路磁碟離線。".into(),
            });
        } else if require_catalog_file && !cat.is_file() {
            issues.push(AvailabilityIssue {
                kind: IssueKind::CatalogMissing,
                path: cat.display().to_string(),
                label: "外部清冊檔案".into(),
                detail: "上次使用的外部清冊檔案目前不存在；為避免誤開空白清冊，請重新指定位置或確認磁碟已掛載。".into(),
            });
        }
    }
    issues
}

pub fn resolve_project_name(root: &Path, config: Option<&Path>) -> String {
    if let Ok(settings) = Settings::load(root, config) {
        let configured = settings.config.project.name.trim();
        if !configured.is_empty() {
            return configured.to_owned();
        }
    }
    root.file_name()
        .and_then(|n| n.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("Repograph")
        .to_owned()
}

pub fn window_title(name: &str, read_only: bool) -> String {
    if read_only {
        format!("{name}（唯讀）— Repograph")
    } else {
        format!("{name} — Repograph")
    }
}

pub fn is_persisted_pref_key(key: &str) -> bool {
    key.starts_with("repograph.")
        && key != "repograph.mockReadOnly"
        && key.len() <= MAX_PREF_KEY_LEN
        && !key.chars().any(char::is_control)
}

pub fn sanitize_hash(hash: &str) -> String {
    let trimmed = hash.trim();
    if trimmed.is_empty()
        || !trimmed.starts_with("#/")
        || trimmed.len() > MAX_HASH_LEN
        || trimmed.chars().any(char::is_control)
    {
        return String::new();
    }
    trimmed.to_owned()
}

fn absolutize(path: &Path) -> PathBuf {
    fs::canonicalize(path)
        .or_else(|_| std::path::absolute(path))
        .unwrap_or_else(|_| path.to_path_buf())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn recent_profiles_distinguish_external_config_and_read_only() {
        let mut state = DesktopState::default();
        let editable = LaunchTarget {
            root: PathBuf::from("/tmp/demo-repo"),
            config: Some(PathBuf::from("/tmp/presets/a.toml")),
            catalog: Some(PathBuf::from("/tmp/data/a-catalog.json")),
            read_only: false,
            judge: None,
        };
        let readonly = LaunchTarget {
            read_only: true,
            ..editable.clone()
        };
        let p1 = state.record_opened(&editable, "Demo A".into());
        let p2 = state.record_opened(&readonly, "Demo A".into());
        assert_ne!(p1.id, p2.id);
        assert_eq!(state.recent.len(), 2);
        assert_eq!(state.last_project_id.as_deref(), Some(p2.id.as_str()));

        // Re-opening editable moves it to front without duplicating and preserves last_hash.
        assert!(state.set_last_hash(&p1.id, "#/assets?category=building"));
        let p1_again = state.record_opened(&editable, "Demo A".into());
        assert_eq!(p1_again.id, p1.id);
        assert_eq!(p1_again.last_hash, "#/assets?category=building");
        assert_eq!(state.recent.len(), 2);
        assert_eq!(state.recent[0].id, p1.id);
    }

    #[test]
    fn offline_external_catalog_is_detected_before_opening_blank_catalog() {
        let dir = tempdir().unwrap();
        let repo = dir.path().join("repo");
        fs::create_dir_all(&repo).unwrap();
        let missing_catalog = dir.path().join("external-disk").join("catalog.json");
        let existing_dir_missing_file = dir.path().join("missing-catalog.json");

        let unmounted = ProjectProfile {
            id: "1".into(),
            name: "Repo".into(),
            root: repo.clone(),
            config: None,
            catalog: Some(missing_catalog),
            read_only: false,
            judge: None,
            last_hash: "#/assets".into(),
            last_opened_at: String::new(),
            catalog_existed: true,
        };
        let issues = check_profile_availability(&unmounted);
        assert_eq!(issues.len(), 1);
        assert_eq!(issues[0].kind, IssueKind::CatalogParentMissing);

        let moved_file = ProjectProfile {
            catalog: Some(existing_dir_missing_file),
            ..unmounted
        };
        let issues2 = check_profile_availability(&moved_file);
        assert_eq!(issues2.len(), 1);
        assert_eq!(issues2[0].kind, IssueKind::CatalogMissing);
    }

    #[test]
    fn store_persists_atomically_and_filters_preferences() {
        let dir = tempdir().unwrap();
        let store = DesktopStore::new(dir.path().join("repograph/desktop-state.json"));
        let mut state = DesktopState::default();
        assert!(state.set_pref("repograph.theme", Some("stone".into())));
        assert!(state.set_pref("repograph.navigation-width", Some("220".into())));
        assert!(!state.set_pref("unrelated.key", Some("1".into())));
        assert!(!state.set_pref("repograph.mockReadOnly", Some("1".into())));
        store.save(&state).unwrap();

        let reloaded = store.load();
        assert_eq!(
            reloaded.prefs.get("repograph.theme").map(String::as_str),
            Some("stone")
        );
        assert_eq!(
            reloaded
                .prefs
                .get("repograph.navigation-width")
                .map(String::as_str),
            Some("220")
        );
        assert_eq!(reloaded.prefs.len(), 2);
    }

    #[test]
    fn sanitize_hash_accepts_app_routes_and_rejects_invalid_values() {
        assert_eq!(sanitize_hash("#/assets?sets=files"), "#/assets?sets=files");
        assert_eq!(sanitize_hash("javascript:alert(1)"), "");
        assert_eq!(sanitize_hash("#assets"), "");
        assert_eq!(sanitize_hash("#/docs\nfoo"), "");
    }
}
