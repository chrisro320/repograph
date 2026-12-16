use super::*;
use serde::Serialize;
use std::collections::BTreeMap;
#[derive(Serialize)]
pub struct Heading {
    pub level: u8,
    pub text: String,
    pub slug: String,
    pub line: usize,
}
#[derive(Serialize)]
pub struct DocLink<'a> {
    pub path: &'a str,
    pub title: &'a str,
}
#[derive(Serialize)]
pub struct DocSummary<'a> {
    pub path: &'a str,
    pub title: &'a str,
    pub excerpt: &'a str,
    #[serde(flatten)]
    pub classification: ClassifiedDoc<'a>,
    pub zone: Option<&'a str>,
    pub size: u64,
    pub mtime: String,
    pub headings: usize,
    pub outbound: usize,
    pub broken: usize,
}
#[derive(Serialize)]
pub struct ContentMatch<'a> {
    pub path: &'a str,
    pub title: &'a str,
    pub snippet: String,
    pub source: Option<&'a str>,
}
#[derive(Serialize)]
pub struct DocDetail<'a> {
    pub path: &'a str,
    pub title: &'a str,
    #[serde(flatten)]
    pub classification: ClassifiedDoc<'a>,
    pub revision: &'a str,
    pub replaces: Vec<DocLink<'a>>,
    pub markdown: &'a str,
    pub headings: &'a [Heading],
    pub links: Vec<&'a Ref>,
    pub inbound: Vec<RefHit<'a>>,
}
#[derive(Serialize)]
pub struct TextFile<'a> {
    pub path: &'a str,
    pub content: String,
    pub truncated: bool,
    pub language: &'static str,
    pub size: u64,
}
#[derive(Serialize)]
pub struct TreeNode<'a> {
    pub name: &'a str,
    pub path: &'a str,
    #[serde(rename = "type")]
    pub ty: &'static str,
    pub size: u64,
    pub files: Option<usize>,
    pub kind: Option<FileKind>,
    pub zone: Option<&'a str>,
    pub role: Option<ZoneRole>,
    pub noise: bool,
    pub git: Option<GitFileState>,
    pub has_children: bool,
}
#[derive(Serialize)]
pub struct TreeResponse<'a> {
    pub path: &'a str,
    pub children: Vec<TreeNode<'a>>,
}
#[derive(Serialize)]
pub struct AssetItem<'a> {
    pub path: &'a str,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub linked: bool,
    pub name: &'a str,
    pub kind: FileKind,
    pub ext: String,
    pub size: u64,
    pub mtime: String,
    pub zone: Option<&'a str>,
    pub width: Option<usize>,
    pub height: Option<usize>,
    pub status: &'static str,
    pub content_changed: bool,
    pub disagreement: bool,
    #[serde(flatten)]
    pub classification: Classification<'a>,
    pub fields: &'a Fields,
    pub tags: &'a [String],
    pub cleanup: Option<Cleanup>,
    pub inbound: usize,
    pub dup_group: Option<&'a str>,
    pub has_provenance: bool,
    pub protect: Vec<ProtectReason>,
    pub set: Option<SetRef<'a>>,
}
#[derive(Serialize)]
pub struct AssetPage<'a> {
    pub total: usize,
    pub offset: usize,
    pub items: Vec<AssetItem<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub layout: Option<Vec<u32>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub layout_width: Option<Vec<u32>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub position: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_set: Option<usize>,
}
#[derive(Serialize)]
pub struct AssetDetail<'a> {
    #[serde(flatten)]
    pub item: AssetItem<'a>,
    pub meta: Option<std::borrow::Cow<'a, AssetMeta>>,
    pub refs: Vec<RefHit<'a>>,
    pub duplicates: Vec<&'a str>,
    pub git_last: Option<CommitBrief>,
}
#[derive(Serialize)]
pub struct KeyDoc<'a> {
    pub path: &'a str,
    pub title: &'a str,
    pub exists: bool,
    pub maturity: Option<Maturity>,
    pub has_newer_version: bool,
    pub newer_version_missing: bool,
}
#[derive(Serialize)]
pub struct ProjectView<'a> {
    pub name: &'a str,
    pub description: &'a str,
    pub key_docs: Vec<KeyDoc<'a>>,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct CoverPreview<'a> {
    pub path: &'a str,
    pub mtime: String,
}
#[derive(Serialize)]
pub struct ZoneSummary<'a> {
    pub id: &'a str,
    pub label: &'a str,
    pub role: ZoneRole,
    pub agent_policy: AgentPolicy,
    pub description: &'a str,
    pub paths: &'a [String],
    pub inferred: bool,
    pub files: usize,
    pub bytes: u64,
    pub kinds: BTreeMap<&'static str, usize>,
    pub review_todo: usize,
    pub recent_files: usize,
    pub cover: Option<CoverPreview<'a>>,
}
#[derive(Serialize)]
pub struct Totals {
    pub files: usize,
    pub bytes: u64,
    pub kinds: BTreeMap<&'static str, usize>,
}
#[derive(Serialize)]
pub struct CatalogSummary {
    pub planned: usize,
    pub planned_fulfilled: usize,
    pub by_status: BTreeMap<&'static str, usize>,
}
#[derive(Serialize)]
pub struct Health<'a> {
    pub hygiene_state: JobState,
    pub broken_refs: usize,
    pub duplicate_groups: Option<usize>,
    pub duplicate_wasted_bytes: Option<u64>,
    pub orphan_assets: usize,
    pub naming_violations: usize,
    pub format_mismatches: usize,
    pub bloat: Vec<&'a SizeEntry>,
}
#[derive(Serialize)]
pub struct IgnoredDir {
    pub path: String,
    pub source: std::sync::Arc<str>,
    pub line: usize,
}

#[derive(Serialize)]
pub struct Overview<'a> {
    pub project: ProjectView<'a>,
    pub totals: Totals,
    pub zones: Vec<ZoneSummary<'a>>,
    pub ignored_dirs: &'a [IgnoredDir],
    pub ephemeral_hotspots: Vec<SizeEntry>,
    pub health: Health<'a>,
    pub catalog: CatalogSummary,
    pub git: Option<GitSummary>,
}
