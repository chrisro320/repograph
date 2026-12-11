use super::{catalog::body, query::Params};
use crate::{changes, error::{classify, ok}, plugins::runtime::{self, CancellationToken, Prepared}, state::App};
use anyhow::Result;
use axum::{body::Bytes, extract::{Path, Query, State}, response::{IntoResponse, Response}};
use repograph_core::{cleanup::TxEngine, error::{invalid, missing}, plugins::Point};
use serde::Deserialize;
use serde_json::json;
use std::path::PathBuf;

fn reply(result: Result<Response>) -> Response {
    result.unwrap_or_else(|e| classify(e).into_response())
}

async fn resolve(app: &App, plugin: String, point: Point, source: Option<PathBuf>) -> Result<Prepared> {
    let root = app.0.plugins.root.clone();
    tokio::task::spawn_blocking(move || {
        let prepared = Prepared::resolve(&root, &plugin, point, &runtime::capabilities())?;
        let Some(source) = source else { return Ok(prepared) };
        if !source.is_absolute() { return Err(invalid(repograph_core::tr!("server.message_053"))); }
        let source = source.canonicalize().ok().filter(|s| s.is_dir()).ok_or_else(|| missing(repograph_core::tr!("server.message_054")))?;
        prepared.with_source(source)
    }).await?
}

pub(crate) async fn plan_action(State(app): State<App>, b: Bytes) -> Response {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Input { plugin: String, action: String, paths: Vec<String> }
    reply(async {
        let input: Input = body(&b)?;
        let generation = app.index().await?;
        let prepared = resolve(&app, input.plugin, Point::FileAction, None).await?;
        let cancel = CancellationToken::new();
        let _guard = cancel.clone().drop_guard();
        let staged = prepared.plan_action(&generation.repo.settings, &input.paths, Some(&input.action), cancel).await?;
        changes::keep(&app, prepared.into_grant(), staged).await
    }.await)
}

pub(crate) async fn plan_import(State(app): State<App>, b: Bytes) -> Response {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Input { plugin: String, source: PathBuf, dest: String }
    reply(async {
        let input: Input = body(&b)?;
        let generation = app.index().await?;
        let prepared = resolve(&app, input.plugin, Point::Importer, Some(input.source)).await?;
        let cancel = CancellationToken::new();
        let _guard = cancel.clone().drop_guard();
        let staged = prepared.stage_import(&generation.repo.settings, &input.dest, cancel).await?;
        changes::keep(&app, prepared.into_grant(), staged).await
    }.await)
}

pub(crate) async fn apply(State(app): State<App>, Path(id): Path<String>) -> Response {
    reply(async {
        let pending = app.0.plans.take(&id).ok_or_else(|| missing(repograph_core::tr!("server.message_055")))?;
        let generation = app.index().await?;
        let read_only = app.0.read_only;
        let (batch_id, label, files) = tokio::task::spawn_blocking(move || -> Result<_> {
            let batch = pending.grant.commit(&pending.staged, &generation.repo.settings, read_only)?;
            Ok((batch, pending.staged.label.clone(), pending.staged.operations.len()))
        }).await??;
        app.refresh_after_move().await;
        Ok(ok(&json!({"batch_id": batch_id, "label": label, "files": files})))
    }.await)
}

pub(crate) async fn discard(State(app): State<App>, Path(id): Path<String>) -> Response {
    let pending = app.0.plans.take(&id);
    reply(async {
        tokio::task::spawn_blocking(move || drop(pending)).await?;
        Ok(ok(&json!({"plan_id": id})))
    }.await)
}

pub(crate) async fn last_change(State(app): State<App>, Query(q): Query<Params>) -> Response {
    let locale = repograph_core::i18n::current();
    reply(async {
        let path = q.required("path")?.to_owned();
        let root = app.0.plugins.root.clone();
        let read_only = app.0.read_only;
        let mut batch = tokio::task::spawn_blocking(move || TxEngine::new(&root, read_only).last_change(&path)).await??;
        if let Some(batch) = &mut batch { batch.label = runtime::render_label(&app.0.plugins.registry, &batch.label, locale); }
        Ok(ok(&batch))
    }.await)
}

pub(crate) async fn undo(State(app): State<App>, Path(id): Path<String>) -> Response {
    reply(async {
        let root = app.0.plugins.root.clone();
        let read_only = app.0.read_only;
        let batch = id.clone();
        tokio::task::spawn_blocking(move || runtime::undo(&root, &batch, read_only)).await??;
        app.refresh_after_move().await;
        Ok(ok(&json!({"batch_id": id})))
    }.await)
}
