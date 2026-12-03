use serde::Serialize;
use std::sync::Arc;
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RefKind {
    MdLink,
    MdImage,
    HtmlAttr,
    CssUrl,
    Import,
    GodotRes,
    Mention,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TargetType {
    File,
    Dir,
    Missing,
    External,
}
#[derive(Clone, Debug, Serialize)]
pub struct Ref {
    pub from: Arc<str>,
    pub line: usize,
    pub col: usize,
    pub raw: String,
    pub kind: RefKind,
    pub target: Option<Arc<str>>,
    pub anchor: Option<String>,
    pub target_type: TargetType,
    pub broken: bool,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RefMatch {
    Exact,
    ViaDir,
    Inside,
}
#[derive(Debug, Serialize)]
pub struct RefHit<'a> {
    #[serde(flatten)]
    pub reference: &'a Ref,
    #[serde(rename = "match")]
    pub how: RefMatch,
}
#[derive(Serialize)]
pub struct RefsResponse<'a> {
    pub path: &'a str,
    #[serde(rename = "type")]
    pub ty: TargetType,
    pub inbound: Vec<RefHit<'a>>,
    pub outbound: Vec<&'a Ref>,
}
