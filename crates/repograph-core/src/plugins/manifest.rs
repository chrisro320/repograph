use super::sections::{
    AssistantSection, CheckSection, ExtractorSection, FileActionSection, ImporterSection, JudgeSection, PanelSection,
    PreviewerSection, ValidateSection, WorkbenchSection,
};
use crate::{error::invalid, i18n::LocalizedText};
use anyhow::Result;
use serde::{Deserialize, Serialize, de::{DeserializeOwned, value::StrDeserializer}};
use std::{collections::BTreeSet, path::{Component, Path}};

pub const API_VERSION: u16 = 1;
pub const DEFAULT_TIMEOUT: u64 = 15_000;
pub const MODEL_SOURCES: &str = "model_sources";

pub fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|c| c.is_ascii_alphanumeric() || b"-_".contains(&c))
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Point { Judge, Extractor, Previewer, Panel, Check, FileAction, Importer, Workbench, Assistant }

impl Point {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Judge => "judge",
            Self::Extractor => "extractor",
            Self::Previewer => "previewer",
            Self::Panel => "panel",
            Self::Check => "check",
            Self::FileAction => "file_action",
            Self::Importer => "importer",
            Self::Workbench => "workbench",
            Self::Assistant => "assistant",
        }
    }

    pub const fn lifecycle(self) -> Lifecycle {
        match self {
            Self::Judge | Self::Previewer | Self::Panel | Self::FileAction => Lifecycle::OneShot,
            Self::Extractor | Self::Check | Self::Importer => Lifecycle::StreamingBatch,
            Self::Workbench | Self::Assistant => Lifecycle::WarmSession,
        }
    }

    pub fn ensure_runnable(self) -> Result<()> {
        if self == Self::Workbench {
            return Err(invalid(crate::tr!("plugins.manifest.no_warm_session")));
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Lifecycle { OneShot, StreamingBatch, WarmSession }

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Extension { pub point: Point, pub version: u16, #[serde(default, skip_serializing_if = "Vec::is_empty")] pub commands: Vec<String> }

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PermissionKind { Read, Network, Cost, Exec, Gpu, StageWrite }

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Permission { pub kind: PermissionKind, pub target: LocalizedText, pub purpose: LocalizedText }

impl Permission {
    pub fn technical_target(&self) -> Option<&str> { self.target.plain() }
}

pub type CapabilitySet = BTreeSet<String>;

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct NegotiatedCapabilities {
    pub enabled: CapabilitySet,
    pub ignored_optional: CapabilitySet,
}

pub fn negotiate_capabilities(
    required: &CapabilitySet,
    optional: &CapabilitySet,
    host: &CapabilitySet,
) -> Result<NegotiatedCapabilities> {
    if let Some(capability) = required.iter().find(|capability| !host.contains(*capability)) {
        return Err(invalid(crate::tr!("plugins.manifest.missing_capability", capability = format_args!("{capability:?}"))));
    }
    Ok(NegotiatedCapabilities {
        enabled: required.union(optional).filter(|capability| host.contains(*capability)).cloned().collect(),
        ignored_optional: optional.difference(host).cloned().collect(),
    })
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Manifest {
    pub id: String,
    pub name: LocalizedText,
    pub description: LocalizedText,
    pub author: String,
    pub source_url: Option<String>,
    pub version: String,
    pub api_version: u16,
    pub extensions: Vec<Extension>,
    pub permissions: Vec<Permission>,
    pub program: Option<String>,
    #[serde(default = "default_timeout")]
    pub timeout_ms: u64,
    #[serde(default, skip_serializing_if = "CapabilitySet::is_empty")]
    pub required_capabilities: CapabilitySet,
    #[serde(default, skip_serializing_if = "CapabilitySet::is_empty")]
    pub optional_capabilities: CapabilitySet,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub judge: Option<JudgeSection>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub extractor: Option<ExtractorSection>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub previewer: Option<PreviewerSection>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub panel: Option<PanelSection>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub check: Option<CheckSection>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_action: Option<FileActionSection>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub importer: Option<ImporterSection>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workbench: Option<WorkbenchSection>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub assistant: Option<AssistantSection>,
}

pub(super) fn default_timeout() -> u64 { DEFAULT_TIMEOUT }

pub(super) fn text(s: &str) -> bool { !s.trim().is_empty() && !s.chars().any(char::is_control) }

pub(super) fn localized_text(value: &LocalizedText) -> bool { value.values().all(text) }

pub(super) fn valid_program_name(name: &str) -> bool {
    let mut bytes = name.bytes();
    name.len() <= 64 && bytes.next().is_some_and(|b| b.is_ascii_alphanumeric())
        && bytes.all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

fn check_tags<T: DeserializeOwned>(table: &toml::Table, array: &str, key: &str, label: &str) -> Result<()> {
    for row in table.get(array).and_then(toml::Value::as_array).into_iter().flatten() {
        if let Some(tag) = row.get(key).and_then(toml::Value::as_str)
            && T::deserialize(StrDeserializer::<serde::de::value::Error>::new(tag)).is_err()
        {
            return Err(invalid(crate::tr!("plugins.manifest.unsupported_tag", label = label, tag = format_args!("{tag:?}"))));
        }
    }
    Ok(())
}

pub(super) fn domain(s: &str) -> bool {
    !s.is_empty() && s.len() <= 253 && s.split('.').all(|p| !p.is_empty() && p.len() <= 63
        && !p.starts_with('-') && !p.ends_with('-') && p.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))
}
fn source_url(s: &str) -> bool {
    let Some(rest) = s.strip_prefix("https://").or_else(|| s.strip_prefix("http://")) else { return false };
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    let (host, port) = host.split_once(':').map_or((host, None), |(h,p)| (h, Some(p)));
    domain(host) && port.is_none_or(|p| p.parse::<u16>().is_ok_and(|n| n > 0))
        && !s.chars().any(|c| c.is_control() || c.is_whitespace() || c == '\\')
}
impl Manifest {
    pub fn parse(bytes: &str) -> Result<Self> {
        let t: toml::Table = bytes.parse().map_err(|_| invalid(crate::tr!("plugins.manifest.invalid_toml")))?;
        for (key, label) in [("id", crate::tr!("plugins.manifest.field_id")), ("name", crate::tr!("plugins.manifest.field_name")), ("description", crate::tr!("plugins.manifest.field_description")), ("author", crate::tr!("plugins.manifest.field_author")), ("version", crate::tr!("plugins.manifest.field_version")), ("api_version", crate::tr!("plugins.manifest.field_api_version")), ("extensions", crate::tr!("plugins.manifest.field_extensions")), ("permissions", crate::tr!("plugins.manifest.field_permissions"))] {
            if !t.contains_key(key) { return Err(invalid(crate::tr!("plugins.manifest.missing_field", label = label))); }
        }
        check_tags::<Point>(&t, "extensions", "point", &crate::tr!("plugins.manifest.point"))?;
        check_tags::<PermissionKind>(&t, "permissions", "kind", &crate::tr!("plugins.manifest.permission_kind"))?;
        let m: Self = toml::Value::Table(t).try_into().map_err(|_| invalid(crate::tr!("plugins.manifest.invalid_schema")))?;
        if !valid_id(&m.id) { return Err(invalid(crate::tr!("plugins.manifest.invalid_id"))); }
        if !localized_text(&m.name) || !localized_text(&m.description) || ![&m.author, &m.version].into_iter().all(|s| text(s)) { return Err(invalid(crate::tr!("plugins.manifest.missing_text"))); }
        if m.source_url.as_deref().is_some_and(|s| !source_url(s)) { return Err(invalid(crate::tr!("plugins.manifest.invalid_url"))); }
        if m.api_version != API_VERSION || m.extensions.iter().any(|e| e.version != 1) { return Err(invalid(crate::tr!("plugins.manifest.incompatible"))); }
        if m.extensions.is_empty() || m.extensions.iter().enumerate().any(|(i,e)| m.extensions[..i].iter().any(|prior| prior.point == e.point)) { return Err(invalid(crate::tr!("plugins.manifest.duplicate_points"))); }
        if m.extensions.iter().any(|e| e.commands.iter().enumerate().any(|(i, c)| e.point != Point::Judge || !matches!(c.as_str(), "rehome" | "estimate" | "classify" | "draft_taxonomy" | "rerank") || e.commands[..i].contains(c))) { return Err(invalid(crate::tr!("plugins.manifest.invalid_commands"))); }
        for p in &m.permissions {
            if !localized_text(&p.target) || !localized_text(&p.purpose) { return Err(invalid(crate::tr!("plugins.manifest.permission_text"))); }
            let target = p.technical_target();
            match p.kind {
                PermissionKind::Network if !target.is_some_and(|s| s == MODEL_SOURCES || domain(s)) => return Err(invalid(crate::tr!("plugins.manifest.network_target"))),
                PermissionKind::Exec if !target.is_some_and(valid_program_name) => return Err(invalid(crate::tr!("plugins.manifest.exec_target"))),
                PermissionKind::Gpu if target != Some("dri") => return Err(invalid(crate::tr!("plugins.manifest.gpu_target"))),
                PermissionKind::StageWrite if target != Some("staged_patches") => return Err(invalid(crate::tr!("plugins.manifest.stage_target"))),
                _ => (),
            }
        }
        if m.has_point(Point::Judge) && m.program.is_none() { return Err(invalid(crate::tr!("plugins.manifest.judge_program"))); }
        if m.has_point(Point::Assistant) && (m.program.is_none()
            || !m.permissions.iter().any(|p| p.kind == PermissionKind::Read && p.technical_target() == Some("project_readonly"))
            || !m.permissions.iter().any(|p| p.kind == PermissionKind::StageWrite)) {
            return Err(invalid(crate::tr!("plugins.manifest.assistant_permissions")));
        }
        if m.program.as_deref().is_some_and(|s| !text(s) || s.contains('\\') || !Path::new(s).components().all(|c| matches!(c, Component::Normal(_)))) { return Err(invalid(crate::tr!("plugins.manifest.program_path"))); }
        if !(100..=120_000).contains(&m.timeout_ms) { return Err(invalid(crate::tr!("plugins.manifest.timeout"))); }
        if !m.required_capabilities.iter().chain(&m.optional_capabilities).all(|capability| text(capability)) {
            return Err(invalid(crate::tr!("plugins.manifest.capability_name")));
        }
        m.validate_sections()?;
        Ok(m)
    }
    fn validate_sections(&self) -> Result<()> {
        let sections: [(Point, Option<&dyn ValidateSection>); 9] = [
            (Point::Judge, self.judge.as_ref().map(|s| s as _)),
            (Point::Extractor, self.extractor.as_ref().map(|s| s as _)),
            (Point::Previewer, self.previewer.as_ref().map(|s| s as _)),
            (Point::Panel, self.panel.as_ref().map(|s| s as _)),
            (Point::Check, self.check.as_ref().map(|s| s as _)),
            (Point::FileAction, self.file_action.as_ref().map(|s| s as _)),
            (Point::Importer, self.importer.as_ref().map(|s| s as _)),
            (Point::Workbench, self.workbench.as_ref().map(|s| s as _)),
            (Point::Assistant, self.assistant.as_ref().map(|s| s as _)),
        ];
        for (point, section) in sections {
            if let Some(section) = section {
                if !self.has_point(point) {
                    return Err(invalid(crate::tr!("plugins.manifest.undeclared_section", point = point.as_str())));
                }
                section.validate()?;
            }
        }
        Ok(())
    }

    pub fn has_point(&self, point: Point) -> bool { self.extensions.iter().any(|e| e.point == point) }

    pub fn declared_domains(&self) -> impl Iterator<Item = &str> {
        self.permissions.iter().filter(|p| p.kind == PermissionKind::Network)
            .filter_map(Permission::technical_target).filter(|target| *target != MODEL_SOURCES)
    }

    pub fn accepts_sources(&self) -> bool {
        self.permissions.iter().any(|p| p.kind == PermissionKind::Network && p.technical_target() == Some(MODEL_SOURCES))
    }

    pub fn check_runnable(&self, point: Point, host: &CapabilitySet) -> Result<NegotiatedCapabilities> {
        if !self.has_point(point) {
            return Err(if point == Point::Judge {
                invalid(crate::tr!("plugins.manifest.no_judge"))
            } else {
                invalid(crate::tr!("plugins.manifest.no_point", point = point.as_str()))
            });
        }
        point.ensure_runnable()?;
        negotiate_capabilities(&self.required_capabilities, &self.optional_capabilities, host)
    }

    pub(super) fn needs_consent(&self, old: &Self) -> bool {
        self.author != old.author || self.source_url != old.source_url || self.description != old.description
            || self.permissions.iter().any(|p| !(old.permissions.contains(p) || p.kind == PermissionKind::Network && p.technical_target() == Some(MODEL_SOURCES)))
            || self.extensions.iter().any(|e| !old.extensions.contains(e))
            || !self.required_capabilities.is_subset(&old.required_capabilities)
            || !self.optional_capabilities.is_subset(&old.optional_capabilities)
            || self.workbench != old.workbench || self.panel != old.panel
            || self.file_action != old.file_action || self.importer != old.importer || self.assistant != old.assistant
    }
}
