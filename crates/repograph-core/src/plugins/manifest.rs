use crate::error::invalid;
use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::path::{Component, Path};

pub const API_VERSION: u16 = 1;
pub const DEFAULT_TIMEOUT: u64 = 15_000;

pub fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|c| c.is_ascii_alphanumeric() || b"-_".contains(&c))
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Point { Judge, Previewer, Importer, Panel, FileAction }

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Extension { pub point: Point, pub version: u16 }

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PermissionKind { Read, Network, Cost }

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Permission { pub kind: PermissionKind, pub target: String, pub purpose: String }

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
}

pub(super) fn default_timeout() -> u64 { DEFAULT_TIMEOUT }

fn text(s: &str) -> bool { !s.trim().is_empty() && !s.chars().any(char::is_control) }
fn domain(s: &str) -> bool {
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
    pub(super) fn parse(bytes: &str) -> Result<Self> {
        let t: toml::Table = bytes.parse().map_err(|_| invalid("讀不懂 plugin.toml，請向作者索取完整的外掛資料夾。"))?;
        for (key, label) in [("id", "識別碼"), ("name", "名稱"), ("description", "用途說明"), ("author", "作者"), ("version", "版本"), ("api_version", "適用的主程式版本"), ("extensions", "提供的功能"), ("permissions", "需要的權限")] {
            if !t.contains_key(key) { return Err(invalid(format!("外掛缺少{label}，請向作者索取完整資料。"))); }
        }
        let m: Self = toml::Value::Table(t).try_into().map_err(|_| invalid("外掛資料填寫方式不符；請確認功能名稱、版本，以及每項權限的對象和用途。"))?;
        if !valid_id(&m.id) { return Err(invalid("外掛識別碼只能用英文字母、數字、短橫線或底線，最多 64 個字。")); }
        if ![&m.name, &m.description, &m.author, &m.version].into_iter().all(|s| text(s)) { return Err(invalid("請填寫外掛名稱、用途、作者和版本，不可留白。")); }
        if m.source_url.as_deref().is_some_and(|s| !source_url(s)) { return Err(invalid("來源請填不含帳密的網頁網址。")); }
        if m.api_version != API_VERSION || m.extensions.iter().any(|e| e.version != 1) { return Err(invalid("這版外掛與目前的主程式不相容，請改用相容版本。")); }
        if m.extensions.is_empty() || m.extensions.iter().enumerate().any(|(i,e)| m.extensions[..i].contains(e)) { return Err(invalid("請列出外掛提供的功能，同一功能不要重複填寫。")); }
        for p in &m.permissions {
            if !text(&p.target) || !text(&p.purpose) { return Err(invalid("請說明每項權限要用在哪裡，以及為什麼需要它。")); }
            if p.kind == PermissionKind::Network && !domain(&p.target) { return Err(invalid("連線對象請逐一填網域名稱，不可填整段網址或萬用字元。")); }
        }
        if m.extensions.iter().any(|e| e.point == Point::Judge) && m.program.is_none() { return Err(invalid("判讀外掛缺少要執行的程式。")); }
        if m.program.as_deref().is_some_and(|s| !text(s) || s.contains('\\') || !Path::new(s).components().all(|c| matches!(c, Component::Normal(_)))) { return Err(invalid("外掛程式必須是資料夾裡的檔案，不能指向資料夾外。")); }
        if !(100..=120_000).contains(&m.timeout_ms) { return Err(invalid("每次等候時間必須介於 100 到 120000 毫秒。")); }
        Ok(m)
    }
    pub(super) fn needs_consent(&self, old: &Self) -> bool {
        self.author != old.author || self.source_url != old.source_url || self.description != old.description || self.permissions.iter().any(|p| !old.permissions.contains(p)) || self.extensions.iter().any(|e| !old.extensions.contains(e))
    }
}
