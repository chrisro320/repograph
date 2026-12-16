use super::{access, catalog::body};
use crate::{error::json_response, state::App};
use axum::{body::Bytes, extract::State, http::StatusCode, response::Response};
use serde::Deserialize;
use serde_json::json;
pub(crate) async fn get(State(app): State<App>) -> Response {
    app.meta().await
}
pub(crate) async fn rescan(State(app): State<App>) -> Response {
    app.manual_rescan();
    app.meta().await
}
pub(crate) async fn linked_media(State(app): State<App>, b: Bytes) -> Response {
    #[derive(Deserialize, serde::Serialize)]
    #[serde(deny_unknown_fields)]
    struct Input {
        path: String,
        target: std::path::PathBuf,
        enabled: bool,
    }
    super::with_unit_refresh(app, move |_, i| {
        let input: Input = body(&b)?;
        i.repo.set_linked_media(&input.path, &input.target, input.enabled)?;
        Ok((crate::error::ok(&input), true))
    }).await
}
pub(crate) async fn create_config(State(app): State<App>, b: Bytes) -> Response {
    #[derive(Deserialize)]
    #[serde(rename_all = "snake_case")]
    enum Location {
        Data,
        Repo,
    }
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Input {
        location: Location,
    }
    let created = access(app.clone(), true, move |app, i| {
        let input: Input = body(&b)?;
        let path = app.create_config(i, matches!(input.location, Location::Repo))?;
        Ok(json_response(StatusCode::CREATED, &json!({ "path": path })))
    })
    .await;
    if created.status().is_success() {
        app.refresh_after_move().await;
    }
    created
}
