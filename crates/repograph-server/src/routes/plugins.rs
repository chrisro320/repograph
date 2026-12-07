use super::{catalog::body, run};
use crate::{error::{json_response, ok}, plugins::LastResult, state::{App, Generation}};
use axum::{body::Bytes, extract::{Path, State}, http::StatusCode, response::Response};
use repograph_core::{config::builtin_packs, error::missing, plugins::PluginInfo};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::path::PathBuf;

#[derive(Serialize)]
struct Detail { #[serde(flatten)] info: PluginInfo, last_result: Option<LastResult> }
fn detail(app: &App, info: PluginInfo) -> Detail {
    let last_result = app.0.plugins.last(&info.id, &info.revision);
    Detail { info, last_result }
}
fn read(app: &App, i: &Generation, id: &str) -> anyhow::Result<Detail> {
    let (installed, _) = app.0.plugins.registry.list(&i.repo.settings.config.project.recommended_plugins)?;
    Ok(detail(app, installed.into_iter().find(|p| p.id == id).ok_or_else(|| missing("這台電腦沒有安裝這個外掛。"))?))
}
pub async fn list(State(app): State<App>) -> Response {
    run(app, |app, i| {
        let recommended = &i.repo.settings.config.project.recommended_plugins;
        let (installed, warning) = app.0.plugins.registry.list(recommended)?;
        let recommended_missing: Vec<_> = recommended.iter().filter(|id| !installed.iter().any(|p| p.id == **id)).collect();
        let packs: Vec<_> = builtin_packs().iter().map(|p| json!({"name": p.name, "label": p.label, "description": p.description, "recommended_plugins": p.recommended_plugins, "enabled": i.repo.settings.packs.iter().any(|a| a.builtin && a.name == p.name)})).collect();
        let installed: Vec<_> = installed.into_iter().map(|p| detail(app, p)).collect();
        Ok(ok(&json!({"installed": installed, "recommended_missing": recommended_missing, "packs": packs, "read_only": app.0.read_only, "warning": warning})))
    }).await
}
pub async fn get(State(app): State<App>, Path(id): Path<String>) -> Response {
    run(app, move |app,i| Ok(ok(&read(app,i,&id)?))).await
}
pub async fn install(State(app): State<App>, b: Bytes) -> Response {
    #[derive(Deserialize)] #[serde(deny_unknown_fields)] struct Input { path: PathBuf }
    run(app, move |app,i| {
        let id = app.0.plugins.registry.install(&body::<Input>(&b)?.path)?;
        app.0.plugins.changed(&id);
        Ok(json_response(StatusCode::CREATED, &read(app,i,&id)?))
    }).await
}
pub async fn remove(State(app): State<App>, Path(id): Path<String>) -> Response {
    run(app, move |app,_| {
        app.0.plugins.registry.remove(&id)?;
        app.0.plugins.changed(&id);
        Ok(ok(&json!({"id":id})))
    }).await
}
pub async fn enable(State(app): State<App>, Path(id): Path<String>, b: Bytes) -> Response {
    #[derive(Deserialize)] #[serde(deny_unknown_fields)] struct Input { enabled: bool, revision: String }
    run(app, move |app,i| {
        let input: Input = body(&b)?;
        app.0.plugins.registry.enable(&id, input.enabled, &input.revision)?;
        if !input.enabled { app.0.plugins.changed(&id); }
        Ok(ok(&read(app,i,&id)?))
    }).await
}
pub async fn rollback(State(app): State<App>, Path(id): Path<String>, b: Bytes) -> Response {
    #[derive(Deserialize)] #[serde(deny_unknown_fields)] struct Input { revision: String }
    run(app, move |app,i| {
        app.0.plugins.registry.rollback(&id, &body::<Input>(&b)?.revision)?;
        app.0.plugins.changed(&id);
        Ok(ok(&read(app,i,&id)?))
    }).await
}
pub async fn set_program(State(app): State<App>, Path((id, name)): Path<(String, String)>, b: Bytes) -> Response {
    #[derive(Deserialize)] #[serde(deny_unknown_fields)] struct Input { path: PathBuf }
    run(app, move |app,i| {
        app.0.plugins.registry.set_exec_override(&id, &name, &body::<Input>(&b)?.path)?;
        app.0.plugins.changed(&id);
        Ok(ok(&read(app,i,&id)?))
    }).await
}
pub async fn clear_program(State(app): State<App>, Path((id, name)): Path<(String, String)>) -> Response {
    run(app, move |app,i| {
        app.0.plugins.registry.clear_exec_override(&id, &name)?;
        app.0.plugins.changed(&id);
        Ok(ok(&read(app,i,&id)?))
    }).await
}
