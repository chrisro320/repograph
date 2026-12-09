use crate::{
    api::{FileKind, RefKind, TargetType},
    config::BoundaryRule,
};
use serde::Serialize;
use std::{collections::BTreeMap, sync::Arc};

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ModuleKind {
    Dir,
    Group,
    Loose,
    Rest,
}

#[derive(Debug, Serialize)]
pub struct ModuleNode {
    pub id: String,
    pub kind: ModuleKind,
    pub label: String,
    pub paths: Vec<String>,
    pub files: usize,
    pub kinds: BTreeMap<&'static str, usize>,
    pub layer: usize,
    pub order: usize,
    pub cycle: Option<usize>,
    pub drill: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub context: bool,
}
#[derive(Debug, Serialize)]
pub struct ModuleEdge {
    pub from: String,
    pub to: String,
    pub refs: usize,
    pub files: usize,
    pub cycle: bool,
    pub rule: Option<String>,
    pub violations: usize,
}
#[derive(Debug, Serialize)]
pub struct BoundaryViolation {
    pub rule: String,
    pub from: Arc<str>,
    pub line: usize,
    pub col: usize,
    pub raw: String,
    pub kind: RefKind,
    pub target: Arc<str>,
    pub from_module: String,
    pub to_module: String,
}
#[derive(Default, Debug, Serialize)]
pub struct Violations {
    pub total: usize,
    pub items: Vec<BoundaryViolation>,
}
#[derive(Debug, Serialize)]
pub struct Suggestion {
    pub plugin_id: String,
    pub name: String,
    pub files: usize,
    pub installed: bool,
}
#[derive(Debug, Default, Serialize)]
pub struct ModuleCoverage {
    pub code_files: usize,
    pub covered: usize,
    pub pending: bool,
    pub suggest: Option<Suggestion>,
}
#[derive(Debug, Serialize)]
pub struct ModuleGraph {
    pub scope: Option<String>,
    pub docs: bool,
    pub nodes: Vec<ModuleNode>,
    pub edges: Vec<ModuleEdge>,
    pub cycles: Vec<Vec<String>>,
    pub rules: Vec<BoundaryRule>,
    pub violations: Violations,
    pub coverage: ModuleCoverage,
    #[serde(skip)]
    pub(crate) code_extensions: BTreeMap<String, usize>,
}
#[derive(Debug, Serialize)]
pub struct ImpactLine {
    pub line: usize,
    pub kind: RefKind,
    pub target: Arc<str>,
}
#[derive(Debug, Serialize)]
pub struct ImpactItem {
    pub path: Arc<str>,
    pub kind: FileKind,
    pub refs: usize,
    pub lines: Vec<ImpactLine>,
    pub via: Vec<Arc<str>>,
}
#[derive(Debug, Serialize)]
pub struct ImpactGroup {
    pub module: String,
    pub label: String,
    pub kind: ModuleKind,
    pub files: usize,
    pub refs: usize,
    pub items: Vec<ImpactItem>,
}
#[derive(Debug, Default, Serialize)]
pub struct ImpactHop {
    pub files: usize,
    pub refs: usize,
    pub groups: Vec<ImpactGroup>,
    pub complete: bool,
}
#[derive(Debug, Serialize)]
pub struct Impact {
    pub path: String,
    #[serde(rename = "type")]
    pub ty: TargetType,
    pub files: usize,
    pub direct: ImpactHop,
    pub second: ImpactHop,
}
