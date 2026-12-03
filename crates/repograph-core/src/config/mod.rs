mod infer;
mod load;
mod zones;
use crate::{api::*, paths::below};
use indexmap::IndexMap;
pub use load::Settings;
use regex::Regex;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
fn strings(items: &[&str]) -> Vec<String> {
    items.iter().map(|s| (*s).to_owned()).collect()
}

#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct Project {
    pub name: String,
    pub description: String,
    pub key_docs: Vec<String>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(default)]
pub struct ScanRules {
    pub exclude: Vec<String>,
    pub noise_dirs: Vec<String>,
    pub noise_files: Vec<String>,
}
impl Default for ScanRules {
    fn default() -> Self {
        Self {
            exclude: strings(&[".git", "node_modules", "target", "__pycache__", ".venv"]),
            noise_dirs: strings(&[
                "dist", "build", ".godot", ".import", ".next", ".cache", ".turbo", "coverage",
            ]),
            noise_files: strings(&["*.import", "*.uid", "*.pyc", "*.md5", ".DS_Store"]),
        }
    }
}
impl ScanRules {
    pub fn excluded(&self, path: &str) -> bool {
        below(path, ".repograph/trash")
            || path
                .split('/')
                .any(|p| p == ".git" || self.exclude.iter().any(|e| e == p))
            || self
                .exclude
                .iter()
                .any(|e| e.contains('/') && below(path, e))
    }
}

#[derive(Debug)]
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

#[derive(Debug, Deserialize, Serialize)]
#[serde(default)]
pub struct Zone {
    pub label: String,
    pub paths: Vec<String>,
    pub role: ZoneRole,
    pub agent_policy: AgentPolicy,
    pub description: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub naming_rule: Option<NamingRule>,
}
impl Default for Zone {
    fn default() -> Self {
        Self {
            label: String::new(),
            paths: Vec::new(),
            role: ZoneRole::Experiment,
            agent_policy: AgentPolicy::ReadOnDemand,
            description: String::new(),
            naming_rule: None,
        }
    }
}
impl Zone {
    pub fn hidden(&self) -> bool {
        self.role == ZoneRole::Ephemeral || self.agent_policy == AgentPolicy::IgnoreByDefault
    }
}

#[derive(Debug, Deserialize, Serialize)]
pub struct CategoryRule {
    pub prefix: String,
    pub category: String,
}
#[derive(Debug, Deserialize, Serialize)]
#[serde(default)]
pub struct AssetRules {
    pub categories: Vec<String>,
    pub category_rules: Vec<CategoryRule>,
}
impl Default for AssetRules {
    fn default() -> Self {
        Self {
            categories: strings(&[
                "concept",
                "ui",
                "icon",
                "character",
                "building",
                "monster",
                "vfx",
                "environment",
                "model_3d",
                "video",
                "audio",
            ]),
            category_rules: Vec::new(),
        }
    }
}
#[derive(Debug, Deserialize, Serialize)]
#[serde(default)]
pub struct ReferenceRules {
    pub extensions: Vec<String>,
}
impl Default for ReferenceRules {
    fn default() -> Self {
        Self {
            extensions: strings(&[
                "md", "ts", "tsx", "js", "mjs", "html", "css", "json", "toml", "gd", "tscn", "tres",
            ]),
        }
    }
}
#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct DocRules {
    pub canonical: Vec<String>,
    pub spec: Vec<String>,
    pub proposal: Vec<String>,
    pub archive: Vec<String>,
}

#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct Config {
    pub project: Project,
    pub scan: ScanRules,
    pub zones: IndexMap<String, Zone>,
    pub assets: AssetRules,
    pub references: ReferenceRules,
    pub docs: Option<DocRules>,
}
