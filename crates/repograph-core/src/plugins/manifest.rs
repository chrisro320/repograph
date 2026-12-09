use super::sections::{
    AssistantSection, CheckSection, ExtractorSection, FileActionSection, ImporterSection, JudgeSection, PanelSection,
    PreviewerSection, ValidateSection, WorkbenchSection,
};
use crate::error::invalid;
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
            return Err(invalid("目前的主程式尚未支援工作臺的常駐工作階段（warm_session），請待主程式更新後再試。"));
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
pub struct Permission { pub kind: PermissionKind, pub target: String, pub purpose: String }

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
        return Err(invalid(format!("主程式不支援外掛必要的能力 {capability:?}；請更新主程式或改用相容的外掛版本。")));
    }
    Ok(NegotiatedCapabilities {
        enabled: required.union(optional).filter(|capability| host.contains(*capability)).cloned().collect(),
        ignored_optional: optional.difference(host).cloned().collect(),
    })
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Manifest {
    pub id: String,
    pub name: String,
    pub description: String,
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
            return Err(invalid(format!("不支援外掛的{label} {tag:?}，請確認拼字或改用相容版本。")));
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
        let t: toml::Table = bytes.parse().map_err(|_| invalid("讀不懂 plugin.toml，請向作者索取完整的外掛資料夾。"))?;
        for (key, label) in [("id", "識別碼"), ("name", "名稱"), ("description", "用途說明"), ("author", "作者"), ("version", "版本"), ("api_version", "適用的主程式版本"), ("extensions", "提供的功能"), ("permissions", "需要的權限")] {
            if !t.contains_key(key) { return Err(invalid(format!("外掛缺少{label}，請向作者索取完整資料。"))); }
        }
        check_tags::<Point>(&t, "extensions", "point", "擴充點")?;
        check_tags::<PermissionKind>(&t, "permissions", "kind", "權限種類")?;
        let m: Self = toml::Value::Table(t).try_into().map_err(|_| invalid("外掛資料填寫方式不符；請確認功能、權限、能力和各功能的設定。"))?;
        if !valid_id(&m.id) { return Err(invalid("外掛識別碼只能用英文字母、數字、短橫線或底線，最多 64 個字。")); }
        if ![&m.name, &m.description, &m.author, &m.version].into_iter().all(|s| text(s)) { return Err(invalid("請填寫外掛名稱、用途、作者和版本，不可留白。")); }
        if m.source_url.as_deref().is_some_and(|s| !source_url(s)) { return Err(invalid("來源請填不含帳密的網頁網址。")); }
        if m.api_version != API_VERSION || m.extensions.iter().any(|e| e.version != 1) { return Err(invalid("這版外掛與目前的主程式不相容，請改用相容版本。")); }
        if m.extensions.is_empty() || m.extensions.iter().enumerate().any(|(i,e)| m.extensions[..i].iter().any(|prior| prior.point == e.point)) { return Err(invalid("請列出外掛提供的功能，同一功能不要重複填寫。")); }
        if m.extensions.iter().any(|e| e.commands.iter().enumerate().any(|(i, c)| e.point != Point::Judge || !matches!(c.as_str(), "rehome" | "estimate" | "classify" | "draft_taxonomy" | "rerank") || e.commands[..i].contains(c))) { return Err(invalid("判讀命令未知或重複，請檢查外掛清單。")); }
        for p in &m.permissions {
            if !text(&p.target) || !text(&p.purpose) { return Err(invalid("請說明每項權限要用在哪裡，以及為什麼需要它。")); }
            match p.kind {
                PermissionKind::Network if p.target != MODEL_SOURCES && !domain(&p.target) => return Err(invalid("連線對象請逐一填網域名稱，不可填整段網址或萬用字元。")),
                PermissionKind::Exec if !valid_program_name(&p.target) => return Err(invalid("執行權限請填程式名稱，不可加上路徑或參數，且最多 64 個英數或 ._- 字元，首字須為英數。")),
                PermissionKind::Gpu if p.target != "dri" => return Err(invalid("顯示卡權限的對象請填 dri，不可指定裝置路徑。")),
                PermissionKind::StageWrite if p.target != "staged_patches" => return Err(invalid("暫存寫入權限的對象請填 staged_patches，不可指定寫入路徑。")),
                _ => (),
            }
        }
        if m.has_point(Point::Judge) && m.program.is_none() { return Err(invalid("判讀外掛缺少要執行的程式。")); }
        if m.has_point(Point::Assistant) && (m.program.is_none()
            || !m.permissions.iter().any(|p| p.kind == PermissionKind::Read && p.target == "project_readonly")
            || !m.permissions.iter().any(|p| p.kind == PermissionKind::StageWrite)) {
            return Err(invalid("助理外掛須提供要執行的程式，並宣告唯讀讀取專案（project_readonly）與暫存寫入（staged_patches）權限。"));
        }
        if m.program.as_deref().is_some_and(|s| !text(s) || s.contains('\\') || !Path::new(s).components().all(|c| matches!(c, Component::Normal(_)))) { return Err(invalid("外掛程式必須是資料夾裡的檔案，不能指向資料夾外。")); }
        if !(100..=120_000).contains(&m.timeout_ms) { return Err(invalid("每次等候時間必須介於 100 到 120000 毫秒。")); }
        if !m.required_capabilities.iter().chain(&m.optional_capabilities).all(|capability| text(capability)) {
            return Err(invalid("請填寫有效的外掛能力名稱，不可留白或含控制字元。"));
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
                    return Err(invalid(format!("外掛有 [{}] 設定，卻未在 extensions 宣告這項功能。", point.as_str())));
                }
                section.validate()?;
            }
        }
        Ok(())
    }

    pub fn has_point(&self, point: Point) -> bool { self.extensions.iter().any(|e| e.point == point) }

    pub fn declared_domains(&self) -> impl Iterator<Item = &str> {
        self.permissions.iter().filter(|p| p.kind == PermissionKind::Network && p.target != MODEL_SOURCES).map(|p| p.target.as_str())
    }

    pub fn accepts_sources(&self) -> bool {
        self.permissions.iter().any(|p| p.kind == PermissionKind::Network && p.target == MODEL_SOURCES)
    }

    pub fn check_runnable(&self, point: Point, host: &CapabilitySet) -> Result<NegotiatedCapabilities> {
        if !self.has_point(point) {
            return Err(if point == Point::Judge {
                invalid("這個外掛沒有提供判讀功能。")
            } else {
                invalid(format!("這個外掛沒有提供 {} 功能，請選擇其他外掛。", point.as_str()))
            });
        }
        point.ensure_runnable()?;
        negotiate_capabilities(&self.required_capabilities, &self.optional_capabilities, host)
    }

    pub(super) fn needs_consent(&self, old: &Self) -> bool {
        self.author != old.author || self.source_url != old.source_url || self.description != old.description
            || self.permissions.iter().any(|p| !(old.permissions.contains(p) || p.kind == PermissionKind::Network && p.target == MODEL_SOURCES))
            || self.extensions.iter().any(|e| !old.extensions.contains(e))
            || !self.required_capabilities.is_subset(&old.required_capabilities)
            || !self.optional_capabilities.is_subset(&old.optional_capabilities)
            || self.workbench != old.workbench || self.panel != old.panel
            || self.file_action != old.file_action || self.importer != old.importer || self.assistant != old.assistant
    }
}
