use super::manifest::{default_timeout, valid_id};
use anyhow::{Result, anyhow};
use serde::Deserialize;
use std::{collections::BTreeMap, fs, io::ErrorKind, path::{Path, PathBuf}};

#[derive(Default)]
pub(super) struct Legacy {
    pub tools: BTreeMap<String, Entry>,
    pub warning: Option<&'static str>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Registrations {
    #[serde(default)]
    tools: BTreeMap<String, toml::Value>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Entry {
    pub path: PathBuf,
    #[serde(default = "default_timeout")]
    pub timeout_ms: u64,
}
impl Legacy {
    pub fn read(file: &Path) -> Result<Self> {
        let text = match fs::read_to_string(file) {
            Ok(t) => t,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Self::default()),
            Err(_) => return Err(anyhow!("無法讀取本機登記，請檢查 tools.toml 的讀取權限。")),
        };
        const INVALID: &str = "本機登記格式不符。請在 tools.toml 填寫 [tools.名稱]、程式的完整路徑，以及 100 到 120000 毫秒的等候時間。";
        let registrations: Registrations = toml::from_str(&text).map_err(|_| anyhow!(INVALID))?;
        let mut data = Self::default();
        for (id, value) in registrations.tools {
            let entry: Option<Entry> = value.try_into().ok();
            match entry {
                Some(p) if valid_id(&id) && p.path.is_absolute() && (100..=120_000).contains(&p.timeout_ms) => { data.tools.insert(id, p); }
                _ => data.warning = Some(INVALID),
            }
        }
        Ok(data)
    }
}
