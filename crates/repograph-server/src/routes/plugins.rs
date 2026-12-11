use super::{catalog::body, run};
use crate::{error::{json_response, ok}, plugins::LastResult, state::{App, Generation}};
use axum::{body::Bytes, extract::{Path, State}, http::StatusCode, response::Response};
use repograph_core::{config::{PackCandidate, PackChoiceStore}, error::{invalid, missing}, plugins::PluginInfo};
use std::sync::{Arc, Mutex};
use crate::state::impacts::{Impacts, dismissals};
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
    Ok(detail(app, installed.into_iter().find(|p| p.id == id).ok_or_else(|| missing(repograph_core::tr!("server.message_088")))?))
}
fn pack_states(i: &Generation) -> anyhow::Result<Vec<serde_json::Value>> {
    let s = &i.repo.settings;
    let dismissed = dismissals(&i.repo)?;
    Ok(i.impacts.catalog(&i.repo)?.iter().map(|candidate @ PackCandidate { info: p, detected, evidence, .. }| json!({
        "name": p.name, "label": p.label, "description": p.description, "recommended_plugins": p.recommended_plugins,
        "source": p.source, "path": p.path, "enabled": s.packs.iter().any(|a| a.name == p.name),
        "project_default": s.pack_defaults.contains(&p.name), "choice": s.pack_choices.get(&p.name),
        "required_by": s.packs.iter().filter(|a| a.extends.contains(&p.name)).map(|a| &a.name).collect::<Vec<_>>(),
        "suggested": detected,
        "evidence": evidence,
        "dismissed": dismissed.contains_key(&p.name),
        "impact": (!dismissed.contains_key(&p.name)).then(|| i.impacts.get(candidate)).flatten(),
    })).collect())
}
pub async fn suggestions(State(app): State<App>) -> Response {
    run(app, |_, i| {
        if i.impacts.catalog_pending() { return Ok(ok(&json!({"pending": true, "packs": []}))); }
        let pending = i.impacts.pending();
        let dismissed = dismissals(&i.repo)?;
        let mut packs = Vec::new();
        for p in i.impacts.catalog(&i.repo)? {
            if dismissed.contains_key(&p.info.name) { continue; }
            if let Some(impact) = i.impacts.get(p) && impact.score() > 0 {
                packs.push((std::cmp::Reverse(impact.score()), &p.info.name, json!({
                    "name": p.info.name, "label": p.info.label, "description": p.info.description,
                    "evidence": p.evidence, "impact": impact,
                })));
            }
        }
        packs.sort_unstable_by(|a,b| (&a.0, a.1).cmp(&(&b.0, b.1)));
        Ok(ok(&json!({"pending": pending, "packs": packs.into_iter().map(|(_,_,p)| p).collect::<Vec<_>>()})))
    }).await
}
pub async fn set_suggestion(State(app): State<App>, Path(name): Path<String>, b: Bytes) -> Response {
    #[derive(Deserialize)] #[serde(deny_unknown_fields)] struct Input { dismissed: bool }
    run(app, move |app, i| {
        let Input { dismissed } = body(&b)?;
        i.impacts.catalog(&i.repo)?.iter().find(|p| p.info.name == name).ok_or_else(|| missing(repograph_core::tr!("server.message_089")))?;
        PackChoiceStore::dismissals(&i.repo.root)?.ok_or_else(|| invalid(repograph_core::tr!("server.message_090")))?.set(&name, dismissed.then_some(true))?;
        if !dismissed { Impacts::start(app.clone(), app.current_index()); }
        Ok(ok(&json!({"dismissed": dismissed})))
    }).await
}
pub async fn list(State(app): State<App>) -> Response {
    run(app, |app, i| {
        let recommended = &i.repo.settings.config.project.recommended_plugins;
        let (installed, warning) = app.0.plugins.registry.list(recommended)?;
        let recommended_missing: Vec<_> = recommended.iter().filter(|id| !installed.iter().any(|p| p.id == **id)).collect();
        let bundled: Vec<_> = app.0.plugins.registry.installable_bundles(&app.0.plugins.bundled).map(|(path, m)| {
            let status = match installed.iter().find(|p| p.id == m.id) {
                None => "not_installed",
                Some(p) if p.version.as_ref() == Some(&m.version) => "installed",
                Some(_) => "different_version",
            };
            json!({"id":m.id, "name":m.name, "description":m.description, "version":m.version, "permissions":m.permissions, "path":path, "status":status})
        }).collect();
        let installed: Vec<_> = installed.into_iter().map(|p| detail(app, p)).collect();
        Ok(ok(&json!({"installed": installed, "bundled":bundled, "recommended_missing": recommended_missing, "packs": pack_states(i)?, "read_only": app.0.read_only, "warning": warning})))
    }).await
}
pub async fn choose_pack(State(app): State<App>, Path(name): Path<String>, b: Bytes) -> Response {
    #[derive(Deserialize)] #[serde(deny_unknown_fields)] struct Input { choice: Option<bool> }
    let saved = run(app.clone(), move |app, i| {
        let input: Input = body(&b)?;
        i.impacts.catalog(&i.repo)?.iter().find(|p| p.info.name == name).ok_or_else(|| missing(repograph_core::tr!("server.message_089")))?;
        let choice = input.choice.filter(|on| *on != i.repo.settings.pack_defaults.contains(&name));
        app.choose_pack(&name, choice)?;
        Ok(ok(&json!({})))
    }).await;
    if !saved.status().is_success() {
        return saved;
    }
    app.refresh_after_move().await;
    run(app, |_, i| Ok(ok(&pack_states(i)?))).await
}
async fn pack_change(app: App, work: impl FnOnce(&App, &Generation) -> anyhow::Result<serde_json::Value> + Send + 'static) -> Response {
    let slot = Arc::new(Mutex::new(None));
    let filled = slot.clone();
    let saved = run(app.clone(), move |app, i| {
        *filled.lock().expect("pack change") = Some(work(app, i)?);
        Ok(ok(&json!({})))
    }).await;
    if !saved.status().is_success() {
        return saved;
    }
    app.refresh_after_move().await;
    let item = slot.lock().expect("pack change").take();
    run(app, move |_, i| Ok(ok(&json!({"item": item, "packs": pack_states(i)?})))).await
}
pub async fn install_pack(State(app): State<App>, b: Bytes) -> Response {
    #[derive(Deserialize)] #[serde(deny_unknown_fields)] struct Input { content: String, #[serde(default)] replace: bool }
    pack_change(app, move |app, _| {
        let Input { content, replace } = body(&b)?;
        let installed = app.install_pack(&content, replace)?;
        Ok(json!({"name": installed.info.name, "label": installed.info.label, "path": installed.info.path, "previous": installed.previous}))
    }).await
}
pub async fn remove_pack(State(app): State<App>, Path(name): Path<String>) -> Response {
    pack_change(app, move |app, _| Ok(json!({"name": name, "content": app.remove_pack(&name)?}))).await
}
pub async fn copy_pack(State(app): State<App>, Path(name): Path<String>) -> Response {
    pack_change(app, move |app, i| {
        let catalog = i.impacts.catalog(&i.repo)?;
        let pack = catalog.iter().find(|p| p.info.name == name).ok_or_else(|| missing(repograph_core::tr!("server.message_089")))?;
        if pack.info.source == repograph_core::api::PackSource::User {
            return Err(invalid(repograph_core::tr!("server.message_091", arg0 = pack.info.label, arg1 = pack.info.path.display())));
        }
        let text = std::fs::read_to_string(&pack.info.path)?;
        let installed = app.install_pack(&text, false)?;
        Ok(json!({"name": installed.info.name, "label": installed.info.label, "path": installed.info.path, "previous": installed.previous}))
    }).await
}
pub async fn get(State(app): State<App>, Path(id): Path<String>) -> Response {
    run(app, move |app,i| Ok(ok(&read(app,i,&id)?))).await
}
pub async fn install(State(app): State<App>, b: Bytes) -> Response {
    #[derive(Deserialize)] #[serde(deny_unknown_fields)] struct Input { path: PathBuf }
    run(app, move |app,i| {
        let Input { path } = body(&b)?;
        #[cfg(not(target_os = "linux"))]
        crate::plugins::require_bundled_install(&app.0.plugins.bundled, &path)?;
        let id = app.0.plugins.registry.install(&path)?;
        app.0.plugins.changed(&id);
        i.extracts.poll(app, &i.repo)?;
        Ok(json_response(StatusCode::CREATED, &read(app,i,&id)?))
    }).await
}
pub async fn remove(State(app): State<App>, Path(id): Path<String>) -> Response {
    run(app, move |app,i| {
        app.0.plugins.registry.remove(&id)?;
        app.0.plugins.changed(&id);
        i.extracts.poll(app, &i.repo)?;
        Ok(ok(&json!({"id":id})))
    }).await
}
pub async fn enable(State(app): State<App>, Path(id): Path<String>, b: Bytes) -> Response {
    #[derive(Deserialize)] #[serde(deny_unknown_fields)] struct Input { enabled: bool, revision: String }
    run(app, move |app,i| {
        let input: Input = body(&b)?;
        app.0.plugins.registry.enable(&id, input.enabled, &input.revision)?;
        if !input.enabled { app.0.plugins.changed(&id); }
        i.extracts.poll(app, &i.repo)?;
        Ok(ok(&read(app,i,&id)?))
    }).await
}
pub async fn rollback(State(app): State<App>, Path(id): Path<String>, b: Bytes) -> Response {
    #[derive(Deserialize)] #[serde(deny_unknown_fields)] struct Input { revision: String }
    run(app, move |app,i| {
        app.0.plugins.registry.rollback(&id, &body::<Input>(&b)?.revision)?;
        app.0.plugins.changed(&id);
        i.extracts.poll(app, &i.repo)?;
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
