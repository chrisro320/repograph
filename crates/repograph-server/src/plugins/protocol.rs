use crate::error::Fault;
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};

pub(crate) type Result<T, E = Fault> = std::result::Result<T, E>;

fn fault(status: StatusCode, code: &'static str, message: &'static str) -> Fault {
    Fault(status, code, message.into())
}
pub(crate) fn invalid_order() -> Fault {
    fault(
        StatusCode::BAD_REQUEST,
        "bad_request",
        "請從工具的模型清單選擇不重複的模型，並保留一個主要模型。",
    )
}
pub(crate) fn malformed() -> Fault {
    fault(
        StatusCode::BAD_GATEWAY,
        "internal",
        "工具回應格式不符，請檢查工具版本。",
    )
}
pub(crate) fn storage() -> Fault {
    fault(
        StatusCode::INTERNAL_SERVER_ERROR,
        "internal",
        "無法讀寫本機工具設定或暫存檔，請檢查檔案權限。",
    )
}
pub(super) fn timed_out() -> Fault {
    fault(
        StatusCode::GATEWAY_TIMEOUT,
        "internal",
        "外掛未在時限內回應，請檢查連線後重試。",
    )
}

pub(super) fn tool_failure(bytes: &[u8]) -> Fault {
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


#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Capability {
    Settings,
    ListModels,
    TestConnection,
    JudgeSet,
    Rehome,
    Estimate,
    Classify,
    DraftTaxonomy,
    Rerank,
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
pub(crate) struct Description {
    name: String,
    version: String,
    #[serde(deserialize_with="known_capabilities")]
    pub capabilities: Vec<Capability>,
    settings_schema: Option<Schema>,
}
fn known_capabilities<'de, D: serde::Deserializer<'de>>(d: D) -> std::result::Result<Vec<Capability>,D::Error> {
    Ok(Vec::<String>::deserialize(d)?.into_iter().filter_map(|s| Capability::deserialize(serde::de::value::StringDeserializer::<D::Error>::new(s)).ok()).collect())
}
#[cfg(test)]
#[test]
fn describe_keeps_known_capabilities_from_newer_plugins() {
    let mut value = serde_json::json!({"name":"judge","version":"2","capabilities":["future_command","classify","rehome"]});
    let desc: Description = serde_json::from_value(value.clone()).unwrap();
    assert!(matches!(desc.capabilities.as_slice(), [Capability::Classify, Capability::Rehome]));
    value["capabilities"][0] = serde_json::json!(3);
    assert!(serde_json::from_value::<Description>(value).is_err());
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
pub(crate) struct Models {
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
pub(crate) struct Config {
    pub model_order: Vec<String>,
    key_status: KeyStatus,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Update {
    pub model_order: Vec<String>,
    pub expected_order: Vec<String>,
}
#[derive(Deserialize, Serialize)]
pub(crate) struct Connection {
    pub ok: bool,
}

pub(crate) fn valid_order(order: &[String]) -> bool {
    !order.is_empty()
        && order.len() <= 128
        && order.iter().enumerate().all(|(i, id)| {
            !id.is_empty()
                && id.len() <= 256
                && !id.chars().any(char::is_control)
                && !order[..i].contains(id)
        })
}
