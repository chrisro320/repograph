use super::{query::Params, run};
use crate::{error::ok, security::path_guard::safe, state::App};
use axum::{extract::{Query, State}, response::Response};
use serde_json::json;
pub(crate) async fn get(State(app): State<App>) -> Response {
    run(app, |_, i| Ok(ok(&i.hygiene.snapshot()))).await
}
pub(crate) async fn space(State(app): State<App>, Query(q): Query<Params>) -> Response {
    run(app, move |_, i| {
        let path = safe(&i.repo, q.get("path").unwrap_or(""))?;
        Ok(ok(&repograph_core::hygiene::space(&i.repo, &path, q.flag("include_noise", false)?)?))
    }).await
}
pub(crate) async fn checks(State(app): State<App>) -> Response {
    run(app, |app, i| Ok(ok(&json!({"checks":i.checks.poll(&app.0.plugins, i)?})))).await
}
