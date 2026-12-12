use crate::error::Fault;
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};

pub(crate) type Result<T, E = Fault> = std::result::Result<T, E>;

fn fault(status: StatusCode, code: &'static str, message: impl Into<String>) -> Fault {
    Fault(status, code, message.into())
}
pub(crate) fn invalid_order() -> Fault {
    fault(
        StatusCode::BAD_REQUEST,
        "bad_request",
        repograph_core::tr!("server.message_105"),
    )
}
pub(crate) fn malformed() -> Fault {
    fault(
        StatusCode::BAD_GATEWAY,
        "plugin_protocol",
        repograph_core::tr!("server.message_106"),
    )
}
pub(crate) fn storage() -> Fault {
    fault(
        StatusCode::INTERNAL_SERVER_ERROR,
        "internal",
        repograph_core::tr!("server.message_107"),
    )
}
pub(super) fn timed_out() -> Fault {
    fault(
        StatusCode::GATEWAY_TIMEOUT,
        "plugin_timeout",
        repograph_core::tr!("server.message_108"),
    )
}

pub(super) fn tool_failure(bytes: &[u8]) -> Fault {
    #[derive(Deserialize)]
    struct Failure<'a> {
        error: &'a str,
    }
    let failure = serde_json::from_slice::<Failure>(bytes).ok();
    let message = match failure.map(|f| f.error) {
        Some("missing_key") => repograph_core::tr!("server.message_109"),
        Some("unauthorized") => repograph_core::tr!("server.message_110"),
        Some("billing") => repograph_core::tr!("server.message_111"),
        Some("model_unavailable") => repograph_core::tr!("server.message_112"),
        Some("rate_limited") => repograph_core::tr!("server.message_113"),
        Some("unreachable") => repograph_core::tr!("server.message_114"),
        Some("provider_error") => repograph_core::tr!("server.message_115"),
        Some("invalid_result") => repograph_core::tr!("server.message_116"),
        Some("invalid_image") => repograph_core::tr!("server.message_117"),
        Some("invalid_config") => repograph_core::tr!("server.message_118"),
        Some("invalid_order") => return invalid_order(),
        Some("invalid_request") => return fault(StatusCode::BAD_REQUEST, "bad_request", repograph_core::tr!("server.tool_invalid_request")),
        Some("storage") => return storage(),
        Some("timeout") => return timed_out(),
        Some("conflict") => {
            return fault(
                StatusCode::CONFLICT,
                "conflict",
                repograph_core::tr!("server.message_119"),
            );
        }
        _ => return fault(StatusCode::BAD_GATEWAY, "plugin_protocol", repograph_core::tr!("server.message_120")),
    };
    fault(StatusCode::BAD_GATEWAY, "internal", message)
}


#[cfg(test)]
#[test]
fn tool_errors_distinguish_rejected_requests_and_redact_unknown_failures() {
    let order = tool_failure(br#"{"error":"invalid_order"}"#);
    let request = tool_failure(br#"{"error":"invalid_request"}"#);
    assert_eq!(order.2, repograph_core::tr!("server.message_105"));
    assert_eq!((request.0, request.1), (StatusCode::BAD_REQUEST, "bad_request"));
    assert_eq!(request.2, repograph_core::tr!("server.tool_invalid_request"));
    assert_ne!(order.2, request.2);
    for output in [b"".as_slice(), b"private output", br#"{"error":"private details"}"#] {
        let failure = tool_failure(output);
        assert_eq!((failure.0, failure.1), (StatusCode::BAD_GATEWAY, "plugin_protocol"));
        assert_eq!(failure.2, repograph_core::tr!("server.message_120"));
    }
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
    ModelSources,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    context_length: Option<u64>,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    source_status: Option<std::collections::BTreeMap<String, CatalogStatus>>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum SourceStatus { Complete, Failed }

#[derive(Deserialize, Serialize)]
struct SourceModel {
    id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    api: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    is_free: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    modalities: Option<Vec<String>>,
    #[serde(default, deserialize_with = "nullable", skip_serializing_if = "Option::is_none")]
    note: Option<Option<String>>,
    #[serde(alias = "context_window", skip_serializing_if = "Option::is_none")]
    context_length: Option<u64>,
}

#[derive(Deserialize, Serialize)]
pub(crate) struct SourceModels {
    status: SourceStatus,
    models: Vec<SourceModel>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

impl SourceModels {
    pub fn well_formed(&self) -> bool { self.models.iter().all(|model| valid_order(std::slice::from_ref(&model.id))) }
}

#[derive(Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
struct SelectedModel { source: String, id: String }

impl SelectedModel {
    fn well_formed(&self) -> bool { source_id(&self.source) && !self.id.trim().is_empty() && valid_order(std::slice::from_ref(&self.id)) }
}

#[derive(Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Thinking { Off, Low, Medium, High }

fn nullable<'de, T: Deserialize<'de>, D: serde::Deserializer<'de>>(value: D) -> std::result::Result<Option<Option<T>>, D::Error> {
    Option::<T>::deserialize(value).map(Some)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct AssistantUpdate {
    #[serde(default, deserialize_with = "nullable")]
    model: Option<Option<SelectedModel>>,
    #[serde(default, deserialize_with = "nullable")]
    thinking: Option<Option<Thinking>>,
}

impl AssistantUpdate {
    pub(crate) fn well_formed(&self) -> bool {
        (self.model.is_some() || self.thinking.is_some()) && self.model.as_ref().and_then(Option::as_ref).is_none_or(SelectedModel::well_formed)
    }
    pub(crate) fn matches(&self, config: &Config) -> bool {
        self.model.as_ref().is_none_or(|model| config.model.as_ref() == Some(model))
            && self.thinking.as_ref().is_none_or(|thinking| config.thinking.as_ref() == Some(thinking))
    }
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum KeyStatus {
    Configured,
    Missing,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum SourceKey {
    Configured,
    Missing,
    NotNeeded,
}
#[derive(Deserialize, Serialize)]
pub(crate) struct SourceInfo {
    pub id: String,
    kind: String,
    label: String,
    pub base: String,
    key_status: SourceKey,
    local: bool,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum PresetKey {
    Required,
    Optional,
    None,
}
#[derive(Deserialize, Serialize)]
pub(crate) struct SourcePreset {
    kind: String,
    label: String,
    base: String,
    key: PresetKey,
}
#[derive(Deserialize, Serialize)]
pub(crate) struct Config {
    pub model_order: Vec<String>,
    key_status: KeyStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sources: Option<Vec<SourceInfo>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    source_presets: Option<Vec<SourcePreset>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub removed: Option<String>,
    #[serde(default, deserialize_with = "nullable", skip_serializing_if = "Option::is_none")]
    model: Option<Option<SelectedModel>>,
    #[serde(default, deserialize_with = "nullable", skip_serializing_if = "Option::is_none")]
    thinking: Option<Option<Thinking>>,
}
fn label(text: &str) -> bool { !text.trim().is_empty() && text.chars().count() <= 120 && !text.chars().any(char::is_control) }
impl Config {
    pub(crate) fn well_formed(&self) -> bool {
        (self.model_order.is_empty() || valid_order(&self.model_order))
            && self.sources.iter().flatten().all(|s| source_id(&s.id) && source_id(&s.kind) && s.base.len() <= 512 && label(&s.label))
            && self.source_presets.as_ref().is_none_or(|p| p.len() <= 32 && p.iter().all(|p| source_id(&p.kind) && p.base.len() <= 512 && label(&p.label)))
            && self.model.as_ref().and_then(Option::as_ref).is_none_or(SelectedModel::well_formed)
    }
}
pub(crate) fn source_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Update {
    pub model_order: Vec<String>,
    pub expected_order: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub manual_model: Option<String>,
}
#[derive(Deserialize, Serialize)]
pub(crate) struct Connection {
    pub ok: bool,
}

pub(crate) fn valid_order(order: &[String]) -> bool {
    order.len() <= 128
        && order.iter().enumerate().all(|(i, id)| {
            !id.is_empty()
                && id.len() <= 256
                && !id.chars().any(char::is_control)
                && !order[..i].contains(id)
        })
}
