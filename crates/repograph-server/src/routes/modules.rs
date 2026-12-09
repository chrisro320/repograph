use super::{
    access,
    catalog::{body, expected},
    manage::require_config,
    query::Params,
    run,
};
use crate::{error::ok, state::App};
use anyhow::Result;
use axum::{
    body::Bytes,
    extract::{Query, State},
    http::HeaderMap,
    response::Response,
};
use repograph_core::{
    api::WriteResult,
    graph,
    manage::{ModuleEdit, edit_module},
};
use serde_json::json;

pub(crate) async fn get(State(app): State<App>, Query(q): Query<Params>) -> Response {
    run(app, move |app, i| {
        let mut graph = graph::modules(
            &i.repo,
            &i.refs,
            q.get("scope").filter(|s| !s.is_empty()),
            q.flag("docs", false)?,
        )?;
        graph.cover(&app.0.plugins.registry, &app.0.plugins.bundled, |id, revision| {
            i.extracts.pending(id, revision)
        })?;
        Ok(ok(&graph))
    })
    .await
}
pub(crate) async fn impact(State(app): State<App>, Query(q): Query<Params>) -> Response {
    run(app, move |_, i| {
        Ok(ok(&graph::impact(&i.repo, &i.refs, &q.path(&i.repo)?, q.flag("include_noise", false)?)?))
    })
    .await
}
async fn write(
    app: App,
    headers: HeaderMap,
    op: impl FnOnce() -> Result<ModuleEdit> + Send + 'static,
) -> Response {
    let saved = access(app.clone(), true, move |app, i| {
        require_config(app, i)?;
        let op = op()?;
        let (revision, item) =
            app.catalog(i)?.edit_project(expected(&headers)?, |text, _| edit_module(&i.repo, text, op))?;
        Ok(if item.is_null() {
            ok(&json!({"revision":revision}))
        } else {
            ok(&WriteResult { revision, item })
        })
    })
    .await;
    if saved.status().is_success() {
        app.refresh_after_move().await;
    }
    saved
}
pub(crate) async fn group(State(app): State<App>, h: HeaderMap, b: Bytes) -> Response {
    write(app, h, move || Ok(ModuleEdit::Group(body(&b)?))).await
}
pub(crate) async fn rule(State(app): State<App>, h: HeaderMap, b: Bytes) -> Response {
    write(app, h, move || Ok(ModuleEdit::Rule(body(&b)?))).await
}
pub(crate) async fn delete_group(State(app): State<App>, Query(q): Query<Params>, h: HeaderMap) -> Response {
    write(app, h, move || Ok(ModuleEdit::DeleteGroup(q.required("id")?.into()))).await
}
pub(crate) async fn delete_rule(State(app): State<App>, Query(q): Query<Params>, h: HeaderMap) -> Response {
    write(app, h, move || Ok(ModuleEdit::DeleteRule(q.required("id")?.into()))).await
}
