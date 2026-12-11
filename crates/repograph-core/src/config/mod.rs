mod choices;
mod detect;
mod files;
mod infer;
mod layers;
mod load;
mod packs;
mod schema;
mod validate;
pub use choices::{PackChoiceStore, PackChoices};
pub use detect::PackEvidence;
pub use packs::{Installed, PackCandidate, UserPacks, bundled_pack_dir, pack_catalog, suggested_packs, user_pack_dir};
pub use schema::*;
mod zones;
use crate::{api::*, i18n::LocalizedText, paths::below};
use indexmap::IndexMap;
pub use load::{Settings, companion_config, effective_config};
use regex::Regex;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
fn strings(items: &[&str]) -> Vec<String> {
    items.iter().map(|s| (*s).to_owned()).collect()
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct Project {
    pub name: String,
    pub description: String,
    pub key_docs: Vec<String>,
    pub recommended_plugins: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(default)]
pub struct ScanRules {
    pub gitignore: bool,
    pub default_ignores: bool,
    pub include: Vec<PathGlob>,
    pub exclude: Vec<String>,
    pub noise_dirs: Vec<String>,
    pub noise_files: Vec<String>,
}
impl Default for ScanRules {
    fn default() -> Self {
        Self {
            gitignore: true,
            default_ignores: true,
            include: Vec::new(),
            exclude: Vec::new(),
            noise_dirs: Vec::new(),
            noise_files: Vec::new(),
        }
    }
}
impl ScanRules {
    pub fn excluded(&self, path: &str) -> bool {
        let path = crate::paths::collision_key(path);
        below(&path, ".repograph/trash")
            || path
                .split('/')
                .any(|p| p == ".git" || self.exclude.iter().any(|e| crate::paths::collision_key(e) == p))
            || self
                .exclude
                .iter()
                .any(|e| e.contains('/') && below(&path, &crate::paths::collision_key(e)))
    }
}

#[derive(Clone, Debug)]
pub struct NamingRule(pub Regex);
impl Serialize for NamingRule {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(self.0.as_str())
    }
}
impl<'de> Deserialize<'de> for NamingRule {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        Regex::new(&String::deserialize(d)?)
            .map(Self)
            .map_err(serde::de::Error::custom)
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(default)]
pub struct Zone {
    pub label: LocalizedText,
    pub paths: Vec<String>,
    pub role: ZoneRole,
    pub agent_policy: AgentPolicy,
    pub description: LocalizedText,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub naming_rule: Option<NamingRule>,
}
impl Default for Zone {
    fn default() -> Self {
        Self {
            label: LocalizedText::default(),
            paths: Vec::new(),
            role: ZoneRole::Experiment,
            agent_policy: AgentPolicy::ReadOnDemand,
            description: LocalizedText::default(),
            naming_rule: None,
        }
    }
}
impl Zone {
    pub fn hidden(&self) -> bool {
        self.role == ZoneRole::Ephemeral || self.agent_policy == AgentPolicy::IgnoreByDefault
    }
}

#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct Config {
    pub project: Project,
    pub scan: ScanRules,
    pub covers: CoverRules,
    pub sets: SetRules,
    pub kinds: IndexMap<String, FileKind>,
    pub families: Vec<Family>,
    pub zones: IndexMap<String, Zone>,
    pub classification: Vec<ClassificationRule>,
    pub taxonomy: TaxonomyConfig,
    pub units: Vec<UnitConfig>,
    pub references: ReferenceRules,
    pub structure: StructureRules,
    pub modules: ModuleConfig,
    pub cleanup: CleanupRules,
    pub infer: Inference,
    pub review: Review,
    pub planning: Planning,
}
