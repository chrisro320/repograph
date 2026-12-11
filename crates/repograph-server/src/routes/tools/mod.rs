use crate::{error::{classify, ok, Fault}, state::App};
use axum::{
    body::Bytes,
    extract::{Path, Query, State, rejection::QueryRejection},
    http::StatusCode,
    response::Response,
};
use crate::plugins::{
    Action, AssistantUpdate, Config, Connection, Description, Models, Result, SourceModels, Update, invalid_order, source_id, storage, valid_order,
};
use repograph_core::plugins::{Point, Registry, source_origin};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{collections::BTreeSet, io::Write};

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
    Ok(ok(&app.0.plugins.tool_lease(id).await?.call::<Description>(Action::Describe, b"{}", |_| true).await?))
}
#[derive(Deserialize)]
pub(crate) struct ModelsQuery { source: Option<String> }

pub(crate) async fn models(State(app): State<App>, Path(id): Path<String>, query: Result<Query<ModelsQuery>, QueryRejection>) -> Result<Response> {
    let Query(query) = query.map_err(|_| bad_source(repograph_core::tr!("server.message_200")))?;
    if let Some(source) = query.source {
        if !source_id(&source) { return Err(bad_source(repograph_core::tr!("server.message_201"))); }
        let input = json!({"source": source}).to_string();
        Ok(ok(&app.0.plugins.tool_lease(id).await?.call::<SourceModels>(Action::Models, input.as_bytes(), SourceModels::well_formed).await?))
    } else {
        Ok(ok(&app.0.plugins.tool_lease(id).await?.call::<Models>(Action::Models, b"{}", |_| true).await?))
    }
}
pub(crate) async fn config(State(app): State<App>, Path(id): Path<String>) -> Result<Response> {
    Ok(ok(&app.0.plugins.tool_lease(id).await?.call::<Config>(Action::Get, b"{}", Config::well_formed).await?))
}
pub(crate) async fn save(State(app): State<App>, Path(id): Path<String>, body: Bytes) -> Result<Response> {
    let _serial = SOURCES.lock().await;
    let tool = app.0.plugins.tool_lease(id).await?;
    if tool.point == Point::Assistant {
        let invalid = || bad_source(repograph_core::tr!("server.message_202"));
        let update: AssistantUpdate = serde_json::from_slice(&body).map_err(|_| invalid())?;
        if !update.well_formed() { return Err(invalid()); }
        return Ok(ok(&tool.call::<Config>(Action::Set, &body, |c| c.well_formed() && update.matches(c)).await?));
    }
    let update: Update = serde_json::from_slice(&body).map_err(|_| invalid_order())?;
    if !valid_order(&update.model_order) || !valid_order(&update.expected_order)
        || update.manual_model.as_ref().is_some_and(|id| {
            !update.model_order.contains(id) || !id.split_once(':').is_some_and(|(source, model)| source_id(source) && !model.trim().is_empty())
        }) {
        return Err(invalid_order());
    }
    if update.model_order.is_empty()
        && tool.call::<Config>(Action::Get, b"{}", Config::well_formed).await?.sources.is_none() {
        return Err(invalid_order());
    }
    Ok(ok(&tool.call::<Config>(Action::Set, &body, |c| c.well_formed() && c.model_order == update.model_order).await?))
}

fn bad_source(message: impl Into<String>) -> Fault { Fault(StatusCode::BAD_REQUEST, "bad_request", message.into()) }
async fn registry<T: Send + 'static>(app: &App, change: impl FnOnce(&Registry) -> anyhow::Result<T> + Send + 'static) -> Result<T> {
    let app = app.clone();
    tokio::task::spawn_blocking(move || change(&app.0.plugins.registry)).await.map_err(|_| storage())?.map_err(classify)
}
async fn set_source(app: &App, id: &str, input: serde_json::Value, accept: impl FnOnce(&Config) -> bool) -> Result<Config> {
    let bytes = serde_json::to_vec(&input).map_err(|_| storage())?;
    app.0.plugins.tool_lease(id.to_owned()).await?.call::<Config>(Action::Set, &bytes, |c| c.well_formed() && c.sources.is_some() && accept(c)).await
}
static SOURCES: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
fn added(config: &Config, before: &BTreeSet<String>, origin: &str) -> Option<String> {
    config.sources.iter().flatten().find(|s| !before.contains(&s.id) && source_origin(&s.base).is_ok_and(|o| o == origin)).map(|s| s.id.clone())
}
pub(crate) async fn add_source(State(app): State<App>, Path(id): Path<String>, body: Bytes) -> Result<Response> {
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Input { kind: String, base: String, #[serde(default)] key: Option<String> }
    let input: Input = serde_json::from_slice(&body).map_err(|_| bad_source(repograph_core::tr!("server.message_203")))?;
    if !source_id(&input.kind) || input.kind.len() > 32 { return Err(bad_source(repograph_core::tr!("server.message_204"))); }
    let key = input.key.filter(|k| !k.trim().is_empty());
    let base = input.base.trim().to_owned();
    if key.as_ref().is_some_and(|k| k.len() > 4096 || k.chars().any(char::is_control) || base.contains(k)) {
        return Err(bad_source(repograph_core::tr!("server.message_205")));
    }
    let origin = source_origin(&base).map_err(classify)?;
    let _serial = SOURCES.lock().await;
    let tool = app.0.plugins.tool_lease(id.clone()).await?;
    let bound_by_host = tool.point != Point::Assistant;
    if bound_by_host {
        let plugin = id.clone();
        registry(&app, move |r| r.source_bindings(&plugin)).await?;
    }
    let current = tool.call::<Config>(Action::Get, b"{}", Config::well_formed).await?;
    let before: BTreeSet<String> = current.sources.iter().flatten().map(|s| s.id.clone()).collect();
    let mut source = json!({"kind": input.kind, "base": base});
    if let Some(key) = key { source["key"] = json!(key); }
    let config = set_source(&app, &id, json!({"add_source": source}), |c| added(c, &before, &origin).is_some()).await?;
    let bound = added(&config, &before, &origin).ok_or_else(storage)?;
    if bound_by_host {
        let (plugin, source) = (id.clone(), bound.clone());
        if let Err(failure) = registry(&app, move |r| r.bind_source(&plugin, &source, &origin)).await {
            let _ = set_source(&app, &id, json!({"remove_source": bound}), |_| true).await;
            return Err(failure);
        }
    }
    Ok(ok(&config))
}
pub(crate) async fn update_source(State(app): State<App>, Path((id, source)): Path<(String, String)>, body: Bytes) -> Result<Response> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Input { base: Option<String>, key: Option<String> }
    if !source_id(&source) { return Err(bad_source(repograph_core::tr!("server.message_201"))); }
    let input: Input = serde_json::from_slice(&body).map_err(|_| bad_source(repograph_core::tr!("server.message_206")))?;
    let base = input.base.map(|base| base.trim().to_owned());
    let proposed = base.as_deref().map(source_origin).transpose().map_err(classify)?;
    let key = input.key.filter(|k| !k.trim().is_empty());
    if base.is_none() && key.is_none() { return Err(bad_source(repograph_core::tr!("server.message_207"))); }
    if key.as_ref().is_some_and(|k| k.len() > 4096 || k.chars().any(char::is_control)) {
        return Err(bad_source(repograph_core::tr!("server.message_205")));
    }
    let _serial = SOURCES.lock().await;
    let tool = app.0.plugins.tool_lease(id.clone()).await?;
    let current = tool.call::<Config>(Action::Get, b"{}", Config::well_formed).await?;
    let row = current.sources.iter().flatten().find(|row| row.id == source).ok_or_else(|| bad_source(repograph_core::tr!("server.message_201")))?;
    if key.as_ref().is_some_and(|key| base.as_deref().unwrap_or(&row.base).contains(key)) {
        return Err(bad_source(repograph_core::tr!("server.message_208")));
    }
    let rebind = proposed.is_some() && tool.point != Point::Assistant;
    let origin = match proposed { Some(origin) => origin, None => source_origin(&row.base).map_err(classify)? };
    let previous = if rebind {
        let (plugin, source, origin) = (id.clone(), source.clone(), origin.clone());
        registry(&app, move |r| r.replace_source_binding(&plugin, &source, Some(&origin))).await?
    } else {
        if tool.point != Point::Assistant {
            let plugin = id.clone();
            registry(&app, move |r| r.source_bindings(&plugin)).await?;
        }
        None
    };
    let mut update = json!({"id": source});
    if let Some(base) = base { update["base"] = json!(base); }
    if let Some(key) = key { update["key"] = json!(key); }
    let reply = set_source(&app, &id, json!({"update_source": update}), |c| {
        c.sources.iter().flatten().any(|row| row.id == source && source_origin(&row.base).is_ok_and(|actual| actual == origin))
    }).await;
    if rebind && reply.is_err() {
        registry(&app, move |r| r.replace_source_binding(&id, &source, previous.as_deref())).await?;
    }
    Ok(ok(&reply?))
}

pub(crate) async fn remove_source(State(app): State<App>, Path((id, source)): Path<(String, String)>) -> Result<Response> {
    if !source_id(&source) { return Err(bad_source(repograph_core::tr!("server.message_201"))); }
    let _serial = SOURCES.lock().await;
    let bound_by_host = app.0.plugins.tool_lease(id.clone()).await?.point != Point::Assistant;
    let config = set_source(&app, &id, json!({"remove_source": source}), |c| c.removed.as_deref() == Some(source.as_str()) && !c.sources.iter().flatten().any(|s| s.id == source)).await?;
    if bound_by_host { registry(&app, move |r| r.unbind_source(&id, &source)).await?; }
    Ok(ok(&config))
}
pub(crate) async fn restore_source(State(app): State<App>, Path((id, source)): Path<(String, String)>) -> Result<Response> {
    if !source_id(&source) { return Err(bad_source(repograph_core::tr!("server.message_201"))); }
    let _serial = SOURCES.lock().await;
    let bound_by_host = app.0.plugins.tool_lease(id.clone()).await?.point != Point::Assistant;
    let rebound = if bound_by_host {
        let (plugin, restored) = (id.clone(), source.clone());
        registry(&app, move |r| r.rebind_source(&plugin, &restored)).await?
    } else { false };
    let result = set_source(&app, &id, json!({"restore_source": source}), |c| c.sources.iter().flatten().any(|s| s.id == source)).await;
    if result.is_err() && rebound { let _ = registry(&app, move |r| r.unbind_source(&id, &source)).await; }
    Ok(ok(&result?))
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
            repograph_core::tr!("server.message_209").into(),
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
