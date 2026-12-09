use super::{
    with_unit_refresh,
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
    manage::{ModuleEdit, edit_module},
};
use serde_json::json;

pub(crate) async fn get(State(app): State<App>, Query(q): Query<Params>) -> Response {
    run(app, move |app, i| {
        let mut graph =
            i.partition.modules(q.get("scope").filter(|s| !s.is_empty()), q.flag("docs", false)?)?;
        graph.cover(&app.0.plugins.registry, &app.0.plugins.bundled, |id, revision| {
            i.extracts.pending(id, revision)
        })?;
        Ok(ok(&graph))
    })
    .await
}
pub(crate) async fn impact(State(app): State<App>, Query(q): Query<Params>) -> Response {
    run(app, move |_, i| Ok(ok(&i.partition.impact(&q.path(&i.repo)?, q.flag("include_noise", false)?)?)))
        .await
}
async fn write(
    app: App,
    headers: HeaderMap,
    op: impl FnOnce() -> Result<ModuleEdit> + Send + 'static,
) -> Response {
    with_unit_refresh(app, move |app, i| {
        require_config(app, i)?;
        let op = op()?;
        let (revision, update) =
            app.catalog(i)?.edit_project(expected(&headers)?, |text, _| edit_module(i, text, op))?;
        let item = update.item;
        let rescan = update.index.is_none();
        if let Some(index) = update.index {
            app.publish_config(index);
        }
        let response = if item.is_null() {
            ok(&json!({"revision":revision}))
        } else {
            ok(&WriteResult { revision, item })
        };
        Ok((response, rescan))
    })
    .await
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
