use crate::error::Fault;
use axum::http::StatusCode;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::{
    collections::BTreeMap,
    io::ErrorKind,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    time::timeout,
};

pub(super) type Result<T, E = Fault> = std::result::Result<T, E>;

fn fault(status: StatusCode, code: &'static str, message: &'static str) -> Fault {
    Fault(status, code, message.into())
}
pub(super) fn invalid_order() -> Fault {
    fault(
        StatusCode::BAD_REQUEST,
        "bad_request",
        "請從工具的模型清單選擇不重複的模型，並保留一個主要模型。",
    )
}
pub(super) fn malformed() -> Fault {
    fault(
        StatusCode::BAD_GATEWAY,
        "internal",
        "工具回應格式不符，請檢查工具版本。",
    )
}
pub(super) fn storage() -> Fault {
    fault(
        StatusCode::INTERNAL_SERVER_ERROR,
        "internal",
        "無法讀寫本機工具設定或暫存檔，請檢查檔案權限。",
    )
}
fn timed_out() -> Fault {
    fault(
        StatusCode::GATEWAY_TIMEOUT,
        "internal",
        "工具未在時限內回應。請檢查連線，或調整 tools.toml 的 timeout_ms。",
    )
}

// Tool-controlled diagnostics may contain provider bodies, credentials or environment values.
// Only recognized codes cross the HTTP boundary, never the diagnostic text, stdout or stderr.
fn tool_failure(bytes: &[u8]) -> Fault {
    #[derive(Deserialize)]
    struct Failure<'a> {
        error: &'a str,
    }
    let failure = serde_json::from_slice::<Failure>(bytes).ok();
    let message = match failure.map(|f| f.error) {
        Some("missing_key") => "主要模型尚未設定金鑰，請先在本機設定後再測試。",
        Some("unauthorized") => "供應商拒絕授權，請檢查主要模型的金鑰與使用權限。",
        Some("billing") => "供應商的額度不足，請檢查帳戶額度。",
        Some("model_unavailable") => "供應商找不到主要模型或判讀端點。",
        Some("rate_limited") => "供應商暫時限制請求，請稍後再試。",
        Some("unreachable") => "無法連線至供應商，請檢查網路與工具設定的服務網址。",
        Some("provider_error") => "供應商暫時無法完成判讀，請稍後再試。",
        Some("invalid_result") => "供應商未回傳有效的判讀結果，請檢查模型是否支援圖片判讀。",
        Some("invalid_image") => "工具無法讀取測試圖片。",
        Some("invalid_config") => "無法解析工具的本機模型設定，請檢查工具設定檔。",
        Some("invalid_order" | "invalid_request") => return invalid_order(),
        Some("storage") => return storage(),
        Some("timeout") => return timed_out(),
        Some("conflict") => {
            return fault(
                StatusCode::CONFLICT,
                "conflict",
                "模型順序已在其他地方變更，請重新讀取。",
            );
        }
        _ => "工具執行失敗，請確認已安裝支援此協定的版本。",
    };
    fault(StatusCode::BAD_GATEWAY, "internal", message)
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Registry {
    #[serde(default)]
    pub tools: BTreeMap<String, Program>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Program {
    path: PathBuf,
    #[serde(default = "default_timeout")]
    timeout_ms: u64,
}
fn default_timeout() -> u64 {
    15_000
}
impl Registry {
    pub async fn load() -> Result<Self> {
        let home = std::env::home_dir()
            .filter(|p| p.is_absolute())
            .ok_or_else(storage)?;
        Self::read(&home.join(".config/repograph/tools.toml")).await
    }
    async fn read(file: &Path) -> Result<Self> {
        let text = match tokio::fs::read_to_string(file).await {
            Ok(text) => text,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Self::default()),
            Err(_) => return Err(storage()),
        };
        let invalid = || {
            fault(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal",
                "tools.toml 格式錯誤：請使用 [tools.名稱]、絕對路徑 path，以及選填的 timeout_ms（100–120000）。",
            )
        };
        let registry: Self = toml::from_str(&text).map_err(|_| invalid())?;
        for (id, program) in &registry.tools {
            if id.is_empty()
                || id.len() > 64
                || !id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
                || !program.path.is_absolute()
                || !(100..=120_000).contains(&program.timeout_ms)
            {
                return Err(invalid());
            }
        }
        Ok(registry)
    }
}

pub(super) enum Action<'a> {
    Describe,
    Models,
    Get,
    Set,
    Test(&'a Path),
}
impl Program {
    pub async fn registered(id: &str) -> Result<Self> {
        Registry::load()
            .await?
            .tools
            .remove(id)
            .ok_or_else(|| fault(StatusCode::NOT_FOUND, "not_found", "本機未登記這個工具。"))
    }
    pub async fn call<T: DeserializeOwned>(&self, action: Action<'_>, input: &[u8]) -> Result<T> {
        const MAX_BYTES: u64 = 1024 * 1024;
        let mut cmd = Command::new(&self.path);
        match action {
            Action::Describe => cmd.arg("describe"),
            Action::Models => cmd.arg("models"),
            Action::Get => cmd.args(["config", "get"]),
            Action::Set => cmd.args(["config", "set"]),
            Action::Test(path) => cmd.args(["test", "--image"]).arg(path),
        };
        let mut child = cmd
            .current_dir("/")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(|_| {
                fault(
                    StatusCode::BAD_GATEWAY,
                    "internal",
                    "無法啟動工具。請檢查 tools.toml 的路徑、執行權限與執行環境。",
                )
            })?;
        let mut stdin = child.stdin.take().expect("piped stdin");
        let mut stdout = child
            .stdout
            .take()
            .expect("piped stdout")
            .take(MAX_BYTES + 1);
        let mut output = Vec::new();
        timeout(Duration::from_millis(self.timeout_ms), async {
            let send = async move {
                stdin.write_all(input).await.map_err(|_| malformed())?;
                Ok(()) // Closing the pipe signals the end of the single JSON document.
            };
            let receive = async {
                let length = stdout
                    .read_to_end(&mut output)
                    .await
                    .map_err(|_| malformed())?;
                if length as u64 > MAX_BYTES {
                    return Err(malformed());
                }
                Ok(())
            };
            tokio::try_join!(send, receive)?;
            let status = child.wait().await.map_err(|_| malformed())?;
            if !status.success() {
                return Err(tool_failure(&output));
            }
            serde_json::from_slice(&output).map_err(|_| malformed())
        })
        .await
        .map_err(|_| timed_out())?
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Capability {
    Settings,
    ListModels,
    TestConnection,
    JudgeSet,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum OrderField {
    OrderedModelIds,
}
#[derive(Deserialize, Serialize)]
struct Schema {
    model_order: OrderField,
}
#[derive(Deserialize, Serialize)]
pub(super) struct Description {
    name: String,
    version: String,
    capabilities: Vec<Capability>,
    settings_schema: Option<Schema>,
}
#[derive(Deserialize, Serialize)]
struct Model {
    id: String,
    label: String,
    api: String,
    is_free: bool,
    modalities: Vec<String>,
    note: Option<String>,
}
#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum CatalogStatus {
    #[default]
    Complete,
    LocalOnly,
}
#[derive(Deserialize, Serialize)]
pub(super) struct Models {
    models: Vec<Model>,
    #[serde(default)]
    catalog_status: CatalogStatus,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum KeyStatus {
    Configured,
    Missing,
}
#[derive(Deserialize, Serialize)]
pub(super) struct Config {
    pub model_order: Vec<String>,
    key_status: KeyStatus,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Update {
    pub model_order: Vec<String>,
    pub expected_order: Vec<String>,
}
#[derive(Deserialize, Serialize)]
pub(super) struct Connection {
    pub ok: bool,
}

pub(super) fn valid_order(order: &[String]) -> bool {
    !order.is_empty()
        && order.len() <= 128
        && order.iter().enumerate().all(|(i, id)| {
            !id.is_empty()
                && id.len() <= 256
                && !id.chars().any(char::is_control)
                && !order[..i].contains(id)
        })
}
