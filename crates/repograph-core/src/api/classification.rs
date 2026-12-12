use super::*;
use crate::i18n::LocalizedText;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

impl Scope {
    pub fn of(kind: FileKind) -> Option<Self> {
        if kind.media() {
            Some(Self::Assets)
        } else if kind == FileKind::Doc {
            Some(Self::Docs)
        } else {
            None
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PackSource {
    Config,
    Project,
    User,
    #[default]
    Bundled,
}
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub struct PackInfo {
    pub name: String,
    pub label: LocalizedText,
    pub description: LocalizedText,
    #[serde(default)]
    pub recommended_plugins: Vec<String>,
    #[serde(skip)]
    pub source: PackSource,
    #[serde(skip)]
    pub path: std::path::PathBuf,
    #[serde(skip)]
    pub extends: Vec<String>,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Label {
    pub id: String,
    pub label: LocalizedText,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct ReviewField {
    pub id: String,
    pub label: LocalizedText,
    #[serde(rename = "type")]
    pub ty: FieldType,
    #[serde(default)]
    pub protects: bool,
    #[serde(default)]
    pub protect_label: LocalizedText,
}
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum FieldValue {
    Bool(bool),
    Text(String),
}
pub type Fields = BTreeMap<String, FieldValue>;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Node {
    pub id: String,
    pub label: LocalizedText,
    #[serde(default)]
    pub note: LocalizedText,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Suggestion {
    pub sha256: Option<crate::scan::ContentHash>,
    pub category: Option<String>,
    pub maturity: Option<Maturity>,
    pub tags: Vec<String>,
    pub needs_vision: bool,
    pub reason: String,
    pub confidence: f64,
    pub by: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    pub at: String,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SecondOpinion {
    pub sha256: crate::scan::ContentHash,
    pub suggestion_at: String,
    pub category: Option<String>,
    pub provider: String,
    pub model: String,
    pub confidence: f64,
    pub reason: Option<String>,
    pub judged_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accepted_first: Option<Suggestion>,
}
#[derive(Clone, Copy, Debug, Serialize)]
pub struct Classification<'a> {
    pub category: Option<&'a str>,
    pub category_source: Option<&'static str>,
    pub category_unknown: bool,
    pub suggestion: Option<&'a Suggestion>,
    pub unit: Option<&'a UnitRef>,
}
#[derive(Serialize)]
pub struct ClassifiedDoc<'a> {
    #[serde(flatten)]
    pub classification: Classification<'a>,
    pub maturity: Option<Maturity>,
    pub maturity_source: Option<CatalogSource>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub replaced_by: Option<DocLink<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pending_replaced_by: Option<&'a str>,
}
#[derive(Debug, Default, Serialize)]
pub struct Coverage {
    pub total: usize,
    pub human: usize,
    pub agent: usize,
    pub set: usize,
    pub rule: usize,
    pub none: usize,
    pub suggested: usize,
    pub suggested_sets: usize,
    pub unjudged: usize,
    pub disputed: usize,
    pub needs_vision: usize,
}
#[derive(Debug, Default, Serialize)]
pub struct Counts {
    pub assets: Coverage,
    pub docs: Coverage,
}
#[derive(Debug, Serialize)]
pub struct TaxNode<'a> {
    #[serde(flatten)]
    pub node: &'a Node,
    pub children: Vec<TaxNode<'a>>,
    pub count: usize,
    pub suggested: usize,
    pub oversized: bool,
    pub cover: Option<CoverPreview<'a>>,
    pub previews: Vec<CoverPreview<'a>>,
}
#[derive(Debug, Serialize)]
pub struct TagCount<'a> {
    #[serde(flatten)]
    pub tag: &'a Label,
    pub count: usize,
}

#[derive(Debug, Serialize)]
pub struct UnjudgedAssetPreview<'a> {
    pub path: &'a str,
    pub kind: FileKind,
    pub mtime: String,
}

#[derive(Debug, Serialize)]
pub struct UnjudgedDocPreview<'a> {
    pub path: &'a str,
    pub title: &'a str,
    pub excerpt: &'a str,
}

#[derive(Debug, Default, Serialize)]
pub struct UnjudgedPreviews<'a> {
    pub asset_counts: BTreeMap<&'static str, usize>,
    pub assets: Vec<UnjudgedAssetPreview<'a>>,
    pub docs: Vec<UnjudgedDocPreview<'a>>,
}
#[derive(Debug, Serialize)]
pub struct Taxonomy<'a> {
    pub assets: Vec<TaxNode<'a>>,
    pub docs: Vec<TaxNode<'a>>,
    pub tags: Vec<TagCount<'a>>,
    pub guide: bool,
    pub max_leaf: Option<usize>,
    pub counts: Counts,
    pub unjudged_previews: UnjudgedPreviews<'a>,
}
#[derive(Debug, Serialize)]
pub struct UnitRef {
    #[serde(rename = "type")]
    pub ty: String,
    pub id: String,
    pub title: String,
}
#[derive(Debug, Serialize)]
pub struct UnitIdentity {
    #[serde(flatten)]
    pub unit: UnitRef,
    pub status: Option<String>,
    pub status_label: Option<crate::i18n::LocalizedText>,
    pub group: String,
}
