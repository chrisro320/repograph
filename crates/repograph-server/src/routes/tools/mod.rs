use crate::{error::ok, state::App};
use axum::{
    body::Bytes,
    extract::{Path, State},
    response::Response,
};
use crate::plugins::{
    Action, Config, Connection, Description, Models, Result, Update, invalid_order, storage, valid_order,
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
        tools: app.0.plugins.registry.judges().map_err(crate::error::classify)?,
        read_only: app.0.read_only,
    }))
}
pub(crate) async fn describe(State(app): State<App>, Path(id): Path<String>) -> Result<Response> {
    Ok(ok(&app.0.plugins.lease(id).await?.call::<Description>(Action::Describe, b"{}", |_| true).await?))
}
pub(crate) async fn models(State(app): State<App>, Path(id): Path<String>) -> Result<Response> {
    Ok(ok(&app.0.plugins.lease(id).await?.call::<Models>(Action::Models, b"{}", |_| true).await?))
}
pub(crate) async fn config(State(app): State<App>, Path(id): Path<String>) -> Result<Response> {
    Ok(ok(&app.0.plugins.lease(id).await?.call::<Config>(Action::Get, b"{}", |c| valid_order(&c.model_order)).await?))
}
pub(crate) async fn save(State(app): State<App>, Path(id): Path<String>, body: Bytes) -> Result<Response> {
    let update: Update = serde_json::from_slice(&body).map_err(|_| invalid_order())?;
    if !valid_order(&update.model_order) || !valid_order(&update.expected_order) {
        return Err(invalid_order());
    }
    Ok(ok(&app.0.plugins.lease(id).await?.call::<Config>(Action::Set, &body, |c| c.model_order == update.model_order).await?))
}

const IMAGE: &[u8] = b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR\x00\x00\x00\x40\x00\x00\x00\x40\x01\x00\x00\x00\x00\x82\x12\x4c\x73\x00\x00\x00\x14IDAT\x78\xda\x63\xf8\x0f\x04\x0c\x20\x30\xca\x18\x65\x90\xce\x00\x00\xf1\x20\xff\x01\xc4\xa2\x3e\xd2\x00\x00\x00\x00IEND\xae\x42\x60\x82";
pub(crate) async fn test(State(app): State<App>, Path(id): Path<String>, body: Bytes) -> Result<Response> {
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
    let tool = app.0.plugins.lease(id).await?;
    let mut image = tempfile::Builder::new()
        .prefix("repograph-test-")
        .suffix(".png")
        .tempfile()
        .map_err(|_| storage())?;
    image.write_all(IMAGE).map_err(|_| storage())?;
    Ok(ok(&tool.call::<Connection>(Action::Test(image.path()), b"{}", |r| r.ok).await?))
}
