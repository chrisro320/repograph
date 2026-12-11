use super::*;
use globset::GlobBuilder;
use regex::bytes::{Regex, RegexBuilder};
use std::{collections::BTreeMap, sync::Arc};
use toml::{Table, Value};

pub(super) fn check_glob_budget(table: &Table) -> anyhow::Result<()> {
    const MAX_GLOBS: usize = 1024;
    const MAX_BYTES: usize = 4096;
    let mut count = 0;
    let mut list = |key: &str, list: Option<&Value>, field: Option<&str>| -> anyhow::Result<()> {
        if let Some(items) = list.and_then(Value::as_array) {
            count += items.len();
            anyhow::ensure!(
                count <= MAX_GLOBS,
                crate::tr!("config.schema.glob_count", key = key, max = MAX_GLOBS)
            );
            for item in items {
                if let Some(s) = field
                    .map_or(Some(item), |f| item.get(f))
                    .and_then(Value::as_str)
                {
                    anyhow::ensure!(
                        s.len() <= MAX_BYTES,
                        crate::tr!("config.schema.glob_length", key = key, max = MAX_BYTES)
                    );
                }
            }
        }
        Ok(())
    };
    list(
        "scan.noise_files",
        table.get("scan").and_then(|v| v.get("noise_files")),
        None,
    )?;
    list("classification.glob", table.get("classification"), Some("glob"))?;
    list("scan.include", table.get("scan").and_then(|v| v.get("include")), None)?;
    list("scan.noise_dirs", table.get("scan").and_then(|v| v.get("noise_dirs")), None)?;
    list(
        "taxonomy.rules.glob",
        table.get("taxonomy").and_then(|v| v.get("rules")),
        Some("glob"),
    )?;
    list("structure.paths.glob", table.get("structure").and_then(|v| v.get("paths")), Some("glob"))
        .map_err(|e| anyhow::anyhow!(crate::tr!("config.schema.structure_glob_budget", e = e)))?;
    if let Some(units) = table.get("units").and_then(Value::as_array) {
        for unit in units {
            list("units.roots", unit.get("roots"), None)?;
        }
    }
    Ok(())
}

#[derive(Clone, Debug)]
pub struct PathGlob {
    pub(super) pattern: String,
    matcher: Regex,
}
impl PathGlob {
    pub(crate) fn is_match(&self, path: &str) -> bool {
        self.matcher.is_match(path.as_bytes())
    }
    pub(crate) fn includes(&self, path: &str, ancestor: bool) -> bool {
        if std::iter::once(path).chain(crate::paths::parents(path)).any(|p| self.is_match(p)) {
            return true;
        }
        if !ancestor { return false; }
        let plain = self.pattern.split(['*', '?', '[', '{']).next().unwrap();
        if plain == self.pattern { return below(plain, path); }
        let prefix = plain.rsplit_once('/').map_or("", |(p, _)| p);
        (below(path, prefix) || below(prefix, path)) && (plain.starts_with(path) || path.starts_with(plain))
    }
}
impl Serialize for PathGlob {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&self.pattern)
    }
}
impl<'de> Deserialize<'de> for PathGlob {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let pattern = String::deserialize(d)?;
        let glob = GlobBuilder::new(&pattern)
            .literal_separator(true)
            .build()
            .map_err(serde::de::Error::custom)?;
        let matcher = RegexBuilder::new(glob.regex())
            .dot_matches_new_line(true)
            .build()
            .map_err(serde::de::Error::custom)?;
        Ok(Self { pattern, matcher })
    }
}
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct ClassificationRule {
    pub glob: PathGlob,
    pub scope: Scope,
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
    pub(crate) fn same_matchers(&self, other: &Self) -> bool {
        self.rules
            .iter()
            .map(|r| (r.scope, &r.glob.pattern))
            .eq(other.rules.iter().map(|r| (r.scope, &r.glob.pattern)))
    }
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
            return Err(crate::error::invalid(crate::tr!("config.schema.category_missing", id = id)));
        }
        Ok(())
    }
}
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Pattern {
    pub id: Arc<str>,
    pub label: LocalizedText,
    pub regex: NamingRule,
    pub extensions: Option<Vec<String>>,
    #[serde(rename = "try", default)]
    pub probes: Vec<String>,
}
impl Pattern {
    pub fn scans(&self, ext: &str, builtin: bool) -> bool {
        self.extensions
            .as_ref()
            .map_or(builtin, |xs| xs.iter().any(|s| s.eq_ignore_ascii_case(ext)))
    }
}
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Family {
    pub id: String,
    pub label: LocalizedText,
    pub pattern: NamingRule,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Resolver {
    SidecarKey { pattern: String, sidecar: String, key: String },
    JsonAliases {
        file: String,
        pointer: String,
        #[serde(default)]
        base_pointer: Option<String>,
        #[serde(default)]
        suffixes: Vec<String>,
    },
    ManifestName { pattern: String, file: String, pointer: String },
    FileStem { pattern: String, extension: String },
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Base {
    pub nearest_ancestor_with: String,
    #[serde(default)]
    pub fallback_single: bool,
}
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct RefRoot {
    pub prefix: String,
    pub base: Base,
    #[serde(rename = "try", default = "here")]
    pub probes: Vec<String>,
}
fn here() -> Vec<String> {
    strings(&["."])
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(default)]
pub struct ReferenceRules {
    pub extensions: Vec<String>,
    pub roots: Vec<RefRoot>,
    pub patterns: Vec<Pattern>,
    pub resolvers: Vec<Resolver>,
}
impl Default for ReferenceRules {
    fn default() -> Self {
        Self {
            extensions: strings(&[
                "md", "ts", "tsx", "js", "mjs", "html", "css", "json", "toml",
            ]),
            roots: Vec::new(),
            patterns: Vec::new(),
            resolvers: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct StructureRules {
    pub paths: Vec<StructurePath>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(default)]
pub struct ModuleConfig {
    pub groups: Vec<ModuleGroup>,
    pub rules: Vec<BoundaryRule>,
    #[serde(skip)]
    pub pack_rules: std::collections::BTreeSet<String>,
    #[serde(skip)]
    pub pack_groups: std::collections::BTreeSet<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub struct ModuleGroup {
    pub id: String,
    pub label: LocalizedText,
    pub paths: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub struct BoundaryRule {
    pub id: String,
    pub label: LocalizedText,
    pub from: Vec<String>,
    pub to: Vec<String>,
    #[serde(default = "enabled_rule")]
    pub enabled: bool,
    #[serde(skip_deserializing)]
    pub source: String,
}

pub(crate) const DEFAULT_BOUNDARY_LABEL: &str = "repograph:default-boundary-rule";

impl BoundaryRule {
    fn generated_label(&self) -> Option<LocalizedText> {
        Some(LocalizedText::from_key("manage.default_boundary", &[
            ("from", self.from.first()?.clone()),
            ("to", self.to.first()?.clone()),
        ]))
    }

    pub(crate) fn resolve_label(&mut self) {
        if let Some(label) = self.generated_label()
            && self.label.plain().is_some_and(|value| value == DEFAULT_BOUNDARY_LABEL || value == label.get_in(crate::i18n::Locale::ZhTw))
        {
            self.label = label;
        }
    }

    pub(crate) fn stored_label(&self) -> &str {
        if self.generated_label().is_some_and(|label| self.label == label) {
            DEFAULT_BOUNDARY_LABEL
        } else {
            self.label.get()
        }
    }
}

fn enabled_rule() -> bool { true }

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct StructurePath {
    pub id: String,
    #[serde(deserialize_with = "structure_glob")]
    pub glob: PathGlob,
    pub key: String,
    pub base: Option<String>,
}

fn structure_glob<'de, D: Deserializer<'de>>(d: D) -> Result<PathGlob, D::Error> {
    PathGlob::deserialize(d).map_err(|e| {
        serde::de::Error::custom(crate::tr!("config.schema.structure_glob_invalid", e = e))
    })
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(default)]
pub struct Inference {
    pub ephemeral_dirs: Vec<String>,
    pub code_markers: Vec<String>,
}
impl Default for Inference {
    fn default() -> Self {
        Self {
            ephemeral_dirs: Vec::new(),
            code_markers: strings(&["package.json", "Cargo.toml"]),
        }
    }
}
#[derive(Clone, Default, Debug, Deserialize, Serialize)]
#[serde(default)]
pub struct CleanupRules {
    pub sidecars: Vec<String>,
}
#[derive(Clone, Default, Debug, Deserialize, Serialize)]
#[serde(default)]
pub struct Review {
    pub fields: Vec<ReviewField>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(default)]
pub struct Planning {
    pub enabled: bool,
    pub label: LocalizedText,
    pub used_in_hint_label: LocalizedText,
    pub used_in_hint_placeholder: LocalizedText,
    pub prompt_brief_label: LocalizedText,
    pub prompt_brief_placeholder: LocalizedText,
}
impl Default for Planning {
    fn default() -> Self {
        Self {
            enabled: false,
            label: LocalizedText::from_key("config.planning.label", &[]),
            used_in_hint_label: LocalizedText::from_key("config.planning.used_in_label", &[]),
            used_in_hint_placeholder: LocalizedText::from_key("config.planning.used_in_placeholder", &[]),
            prompt_brief_label: LocalizedText::from_key("config.planning.brief_label", &[]),
            prompt_brief_placeholder: LocalizedText::from_key("config.planning.brief_placeholder", &[]),
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct UnitConfig {
    pub id: String,
    pub label: LocalizedText,
    pub roots: Vec<PathGlob>,
    pub manifest: String,
    #[serde(default = "h1")]
    pub title: String,
    pub status: Option<String>,
    #[serde(default)]
    pub groups: Vec<Group>,
    #[serde(default)]
    pub status_labels: BTreeMap<String, LocalizedText>,
}
fn h1() -> String {
    "h1".into()
}
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Group {
    pub id: String,
    pub label: LocalizedText,
    pub under: Option<String>,
    #[serde(default)]
    pub status: Vec<String>,
    #[serde(default)]
    pub status_labels: BTreeMap<String, LocalizedText>,
    pub on_enter: Option<UnitEntryRule>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct UnitEntryRule {
    pub move_to: Option<String>,
    pub set_status: Option<String>,
    pub set_checkbox: Option<UnitCheckbox>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct UnitCheckbox {
    pub label: String,
    #[serde(default)]
    pub aliases: Vec<String>,
    pub checked: bool,
    #[serde(default)]
    pub intro_only: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(default)]
pub struct CoverWords {
    pub tokens: Vec<String>,
    pub phrases: Vec<String>,
    pub dirs: Vec<String>,
}
#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(default)]
pub struct CoverRules {
    pub primary: CoverWords,
    pub secondary: CoverWords,
    pub tertiary: CoverWords,
}
#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(default)]
pub struct SetRules {
    pub generic_words: Vec<String>,
    pub tool_default_words: Vec<String>,
    pub numbered_prefixes: Vec<String>,
    pub roles: Vec<RoleRule>,
}
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct RoleRule {
    pub id: String,
    pub label: LocalizedText,
    pub words: Vec<String>,
    pub cover_rank: i16,
}
