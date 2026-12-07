use super::run;
use crate::{error::ok, state::App};
use axum::{extract::State, response::Response};
use serde_json::json;
pub(crate) async fn get(State(app): State<App>) -> Response {
    run(app, |_, i| Ok(ok(&i.hygiene.snapshot()))).await
}
pub(crate) async fn checks(State(app): State<App>) -> Response {
    run(app, |app, i| Ok(ok(&json!({"checks":i.checks.poll(&app.0.plugins, i)?})))).await
}
