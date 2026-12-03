use super::*;
use globset::{GlobBuilder, GlobMatcher};
use std::{collections::BTreeMap, sync::Arc};

#[derive(Debug)]
pub struct PathGlob(pub GlobMatcher);
impl Serialize for PathGlob {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(self.0.glob().glob())
    }
}
impl<'de> Deserialize<'de> for PathGlob {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        GlobBuilder::new(&String::deserialize(d)?)
            .literal_separator(true)
            .build()
            .map(|g| Self(g.compile_matcher()))
            .map_err(serde::de::Error::custom)
    }
}
#[derive(Debug, Deserialize, Serialize)]
pub struct TaxRule {
    pub scope: Scope,
    pub glob: PathGlob,
    pub category: String,
}
#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct TaxonomyConfig {
    pub assets: Vec<Node>,
    pub docs: Vec<Node>,
    pub tags: Vec<Label>,
    pub rules: Vec<TaxRule>,
    pub guide: Option<String>,
    pub max_leaf: Option<usize>,
}
impl TaxonomyConfig {
    pub fn nodes(&self, scope: Scope) -> &[Node] {
        match scope {
            Scope::Assets => &self.assets,
            Scope::Docs => &self.docs,
        }
    }
    pub fn known(&self, scope: Scope, id: &str) -> bool {
        self.nodes(scope).iter().any(|n| n.id == id)
    }
    pub fn check_category(&self, scope: Scope, id: Option<&str>) -> anyhow::Result<()> {
        if let Some(id) = id
            && !self.known(scope, id)
        {
            return Err(crate::error::invalid(format!(
                "unknown {scope} category {id:?}"
            )));
        }
        Ok(())
    }
}
#[derive(Debug, Deserialize, Serialize)]
pub struct Pattern {
    pub id: Arc<str>,
    pub label: String,
    pub regex: NamingRule,
    pub extensions: Option<Vec<String>>,
}
impl Pattern {
    pub fn scans(&self, ext: &str, builtin: bool) -> bool {
        self.extensions
            .as_ref()
            .map_or(builtin, |xs| xs.iter().any(|s| s.eq_ignore_ascii_case(ext)))
    }
}
#[derive(Debug, Deserialize, Serialize)]
pub struct Base {
    pub nearest_ancestor_with: String,
    #[serde(default)]
    pub fallback_single: bool,
}
#[derive(Debug, Deserialize, Serialize)]
pub struct RefRoot {
    pub prefix: String,
    pub base: Base,
    #[serde(rename = "try", default = "here")]
    pub probes: Vec<String>,
}
fn here() -> Vec<String> {
    strings(&["."])
}
#[derive(Debug, Deserialize, Serialize)]
#[serde(default)]
pub struct ReferenceRules {
    pub extensions: Vec<String>,
    pub roots: Vec<RefRoot>,
    pub patterns: Vec<Pattern>,
}
impl Default for ReferenceRules {
    fn default() -> Self {
        Self {
            extensions: strings(&[
                "md", "ts", "tsx", "js", "mjs", "html", "css", "json", "toml",
            ]),
            roots: Vec::new(),
            patterns: Vec::new(),
        }
    }
}
#[derive(Debug, Deserialize, Serialize)]
#[serde(default)]
pub struct Inference {
    pub ephemeral_dirs: Vec<String>,
    pub code_markers: Vec<String>,
}
impl Default for Inference {
    fn default() -> Self {
        Self {
            ephemeral_dirs: strings(&["tmp", "temp", ".cache", "dist", "build", "out"]),
            code_markers: strings(&["package.json", "Cargo.toml"]),
        }
    }
}
#[derive(Default, Debug, Deserialize, Serialize)]
#[serde(default)]
pub struct CleanupRules {
    pub sidecars: Vec<String>,
}
#[derive(Default, Debug, Deserialize, Serialize)]
#[serde(default)]
pub struct Review {
    pub fields: Vec<ReviewField>,
}
#[derive(Debug, Deserialize, Serialize)]
pub struct UnitConfig {
    pub id: String,
    pub label: String,
    pub roots: Vec<PathGlob>,
    pub manifest: String,
    #[serde(default = "h1")]
    pub title: String,
    pub status: Option<String>,
    #[serde(default)]
    pub groups: Vec<Group>,
    #[serde(default)]
    pub status_labels: BTreeMap<String, String>,
}
fn h1() -> String {
    "h1".into()
}
#[derive(Debug, Deserialize, Serialize)]
pub struct Group {
    pub id: String,
    pub label: String,
    pub under: Option<String>,
    #[serde(default)]
    pub status: Vec<String>,
}
