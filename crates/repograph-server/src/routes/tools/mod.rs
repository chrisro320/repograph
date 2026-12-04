mod protocol;
use crate::{error::ok, state::App};
use axum::{
    body::Bytes,
    extract::{Path, State},
    response::Response,
};
use protocol::{
    Action, Config, Connection, Description, Models, Program, Registry, Result, Update,
    invalid_order, malformed, storage, valid_order,
};
use serde::Serialize;
use std::io::Write;

pub(crate) async fn list(State(app): State<App>) -> Result<Response> {
    #[derive(Serialize)]
    struct List {
        tools: Vec<String>,
        read_only: bool,
    }
    Ok(ok(&List {
        tools: Registry::load().await?.tools.into_keys().collect(),
        read_only: app.0.read_only,
    }))
}
pub(crate) async fn describe(Path(id): Path<String>) -> Result<Response> {
    Ok(ok(&Program::registered(&id)
        .await?
        .call::<Description>(Action::Describe, b"{}")
        .await?))
}
pub(crate) async fn models(Path(id): Path<String>) -> Result<Response> {
    Ok(ok(&Program::registered(&id)
        .await?
        .call::<Models>(Action::Models, b"{}")
        .await?))
}
pub(crate) async fn config(Path(id): Path<String>) -> Result<Response> {
    let config: Config = Program::registered(&id)
        .await?
        .call(Action::Get, b"{}")
        .await?;
    if !valid_order(&config.model_order) {
        return Err(malformed());
    }
    Ok(ok(&config))
}
pub(crate) async fn save(Path(id): Path<String>, body: Bytes) -> Result<Response> {
    let update: Update = serde_json::from_slice(&body).map_err(|_| invalid_order())?;
    if !valid_order(&update.model_order) || !valid_order(&update.expected_order) {
        return Err(invalid_order());
    }
    // The strict input type excludes credentials, paths and commands. Never echo a parse error/body.
    let config: Config = Program::registered(&id)
        .await?
        .call(Action::Set, &body)
        .await?;
    if config.model_order != update.model_order {
        return Err(malformed());
    }
    Ok(ok(&config))
}

// A 64×64 black and white calibration image. Testing must never send an asset or a caller-supplied file.
const IMAGE: &[u8] = b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR\x00\x00\x00\x40\x00\x00\x00\x40\x01\x00\x00\x00\x00\x82\x12\x4c\x73\x00\x00\x00\x14IDAT\x78\xda\x63\xf8\x0f\x04\x0c\x20\x30\xca\x18\x65\x90\xce\x00\x00\xf1\x20\xff\x01\xc4\xa2\x3e\xd2\x00\x00\x00\x00IEND\xae\x42\x60\x82";
pub(crate) async fn test(Path(id): Path<String>, body: Bytes) -> Result<Response> {
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Empty {}
    if !body.is_empty() && serde_json::from_slice::<Empty>(&body).is_err() {
        return Err(crate::error::Fault(
            axum::http::StatusCode::BAD_REQUEST,
            "bad_request",
            "測試只會使用內建測試圖，不接受其他參數。".into(),
        ));
    }
    let tool = Program::registered(&id).await?;
    let mut image = tempfile::Builder::new()
        .prefix("repograph-test-")
        .suffix(".png")
        .tempfile()
        .map_err(|_| storage())?;
    image.write_all(IMAGE).map_err(|_| storage())?;
    let result: Connection = tool.call(Action::Test(image.path()), b"{}").await?;
    if !result.ok {
        return Err(malformed());
    }
    Ok(ok(&result))
}
