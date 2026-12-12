use serde::Serialize;
use std::sync::Arc;
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum RefKind {
    MdLink,
    MdImage,
    HtmlAttr,
    CssUrl,
    Import,
    Pattern(Arc<str>),
    Extractor(Arc<str>),
    Mention,
}
impl Serialize for RefKind {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let kind = match self {
            Self::MdLink => "md_link",
            Self::MdImage => "md_image",
            Self::HtmlAttr => "html_attr",
            Self::CssUrl => "css_url",
            Self::Import => "import",
            Self::Mention => "mention",
            Self::Extractor(id) => return s.collect_str(&format_args!("extractor:{id}")),
            Self::Pattern(id) => return s.collect_str(&format_args!("pattern:{id}")),
        };
        s.serialize_str(kind)
    }
}
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TargetType {
    File,
    Dir,
    Missing,
    External,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub origin: Option<Arc<crate::refs::extracted::Origin>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub strength: Option<crate::refs::extracted::Strength>,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RefMatch {
    Exact,
    ViaDir,
    Inside,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RefSource {
    Official,
    Informal,
    Ephemeral,
}
#[derive(Debug, Serialize)]
pub struct RefHit<'a> {
    #[serde(flatten)]
    pub reference: &'a Ref,
    #[serde(rename = "match")]
    pub how: RefMatch,
    pub source: RefSource,
}
#[derive(Serialize)]
pub struct RefsResponse<'a> {
    pub path: &'a str,
    #[serde(rename = "type")]
    pub ty: TargetType,
    pub inbound: Vec<RefHit<'a>>,
    pub outbound: Vec<&'a Ref>,
}
