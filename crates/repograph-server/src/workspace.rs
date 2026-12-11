use crate::{
    error::{Fault, bad, classify, missing, ok},
    projects::{self, Places, Recents, Target, text},
    security,
    state::App,
};
use anyhow::{Context, Result};
use axum::{
    Router,
    body::Bytes,
    extract::{Path as Segment, Query, Request, State},
    http::{Method, StatusCode},
    middleware,
    response::{IntoResponse, Response},
    routing::{delete, get, post},
};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex, RwLock},
};
use tower::ServiceExt;

const PROJECT_HEADER: &str = "x-repograph-project";
const REMEMBERED: usize = 12;

#[derive(Clone)]
struct Active {
    app: App,
    router: Router,
    target: Target,
    id: Option<String>,
}

pub(crate) struct Workspace {
    active: RwLock<Active>,
    switching: tokio::sync::Mutex<()>,
    recents: Recents,
    data: PathBuf,
    removed: Mutex<Vec<(Value, usize)>>,
    port: u16,
}

type Shared = State<Arc<Workspace>>;

struct Abandon(Option<App>);

impl Drop for Abandon {
    fn drop(&mut self) {
        if let Some(app) = self.0.take() {
            app.close();
        }
    }
}

pub(crate) fn router(target: Target, port: u16, places: Places) -> Result<Router> {
    let (app, settings) = crate::load(
        &target.root,
        target.config.as_deref(),
        target.catalog.as_deref(),
        port,
        target.read_only,
        target.judge.as_deref(),
    )?;
    app.allow_switching();
    app.start_scan(Some(settings));
    let recents = Recents::new(places.state);
    let id = recents.list().ok().and_then(|list| current_id(&list, &target));
    let workspace = Arc::new(Workspace {
        active: RwLock::new(Active { router: crate::project_routes(app.clone()), app, target, id }),
        switching: Default::default(),
        recents,
        data: places.data,
        removed: Default::default(),
        port,
    });
    Ok(Router::new()
        .route("/api/projects", get(list))
        .route("/api/projects/switch", post(switch))
        .route("/api/projects/open", post(open))
        .route("/api/projects/read-only", post(read_only))
        .route("/api/projects/browse", get(browse))
        .route("/api/projects/{id}", delete(remove))
        .route("/api/projects/{id}/restore", post(restore))
        .route_layer(middleware::from_fn_with_state(port, security::workspace_guard))
        .fallback(forward)
        .with_state(workspace))
}

fn current_id(list: &[Value], target: &Target) -> Option<String> {
    let places = || list.iter().filter(|e| target.same_place(e));
    places()
        .find(|e| Target::from_entry(e).is_some_and(|t| t.read_only == target.read_only))
        .or_else(|| places().next())
        .and_then(|e| text(e, "id"))
        .map(str::to_owned)
}

fn reply(result: Result<Value>) -> Response {
    result.map_or_else(|e| classify(e).into_response(), |v| ok(&v))
}

fn parse<T: DeserializeOwned>(body: &Bytes) -> Result<T> {
    serde_json::from_slice(body).map_err(|e| bad(repograph_core::tr!("server.invalid_json", error = e)))
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tokio::task::spawn_blocking(work).await?
}

fn opening_failed(e: anyhow::Error) -> anyhow::Error {
    if e.is::<Fault>() {
        return e;
    }
    Fault(StatusCode::CONFLICT, "open_failed", repograph_core::tr!("server.message_045", e = format!("{e:#}"))).into()
}

fn not_listed() -> anyhow::Error {
    missing(repograph_core::tr!("server.message_046"))
}

impl Workspace {
    fn active(&self) -> Active {
        self.active.read().expect("active project").clone()
    }

    fn listing(&self) -> Result<Value> {
        let current = self.active().id;
        let recent: Vec<Value> = self
            .recents
            .list()?
            .iter()
            .filter_map(|entry| {
                let target = Target::from_entry(entry)?;
                let name = text(entry, "name").map(str::to_owned).unwrap_or_else(|| {
                    target.root.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
                });
                Some(json!({
                    "id": text(entry, "id"),
                    "name": name,
                    "root": target.root,
                    "config": target.config,
                    "catalog": target.catalog,
                    "read_only": target.read_only,
                    "last_opened_at": text(entry, "last_opened_at"),
                    "issue": target.issue_for(Some(entry)),
                }))
            })
            .collect();
        Ok(json!({"current_id": current, "recent": recent}))
    }

    async fn activate(self: &Arc<Self>, target: Target, entry: Option<Value>) -> Result<Value> {
        let Ok(_switching) = self.switching.try_lock() else {
            return Err(Fault(StatusCode::CONFLICT, "conflict", repograph_core::tr!("server.message_047").into()).into());
        };
        if self.active().target == target {
            return Ok(json!({"changed": false, "hash": null}));
        }
        let port = self.port;
        let prepared = target.clone();
        let known = entry.clone();
        let (app, settings) = blocking(move || {
            if let Some(issue) = prepared.issue_for(known.as_ref()) {
                return Err(Fault(StatusCode::CONFLICT, "unavailable", issue).into());
            }
            let root = projects::folder(&prepared.root)?;
            crate::load(
                &root,
                prepared.config.as_deref(),
                prepared.catalog.as_deref(),
                port,
                prepared.read_only,
                prepared.judge.as_deref(),
            )
        })
        .await
        .map_err(opening_failed)?;
        let mut pending = Abandon(Some(app.clone()));
        app.allow_switching();
        app.start_scan(Some(settings));
        let generation = app.ready().await.map_err(opening_failed)?;
        let reader = app.clone();
        let indexed = generation.clone();
        blocking(move || reader.catalog(&indexed)?.read().map(drop))
            .await
            .map_err(opening_failed)?;
        let configured = generation.repo.settings.config.project.name.trim();
        let name = if configured.is_empty() {
            target.root.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
        } else {
            configured.to_owned()
        };
        let stamped = projects::stamp(entry, &target, &name);
        let id = text(&stamped, "id").map(str::to_owned);
        let hash = text(&stamped, "last_hash").filter(|h| h.starts_with("#/")).map(str::to_owned);
        pending.0 = None;
        let next = Active { router: crate::project_routes(app.clone()), app, target, id };
        let previous = std::mem::replace(&mut *self.active.write().expect("active project"), next);
        let recents = self.clone();
        if let Err(e) = blocking(move || recents.recents.record(stamped)).await {
            eprintln!("repograph: {e:#}");
        }
        previous.app.retire().await;
        Ok(json!({"changed": true, "hash": hash}))
    }
}

async fn list(State(ws): Shared) -> Response {
    reply(blocking(move || ws.listing()).await)
}

#[derive(Deserialize)]
struct Pick {
    id: String,
}

async fn switch(State(ws): Shared, body: Bytes) -> Response {
    reply(
        async {
            let Pick { id } = parse(&body)?;
            let lookup = ws.clone();
            let entry = blocking(move || lookup.recents.find(&id)).await?.ok_or_else(not_listed)?;
            let target = Target::from_entry(&entry).ok_or_else(|| bad(repograph_core::tr!("server.message_048")))?;
            ws.activate(target, Some(entry)).await
        }
        .await,
    )
}

#[derive(Deserialize)]
struct Folder {
    root: String,
}

async fn open(State(ws): Shared, body: Bytes) -> Response {
    reply(
        async {
            let Folder { root } = parse(&body)?;
            let lookup = ws.clone();
            let (target, entry) = blocking(move || {
                let root = projects::folder(Path::new(root.trim()))?;
                let active = lookup.active();
                if active.target.root == root {
                    return Ok((active.target, None));
                }
                let list = lookup.recents.list()?;
                if let Some((target, entry)) = list.iter().find_map(|e| {
                    Target::from_entry(e).filter(|t| t.root == root).map(|t| (t, e.clone()))
                }) {
                    return Ok((target, Some(entry)));
                }
                let catalog = (!root.join(".repograph/catalog.json").is_file())
                    .then(|| projects::default_catalog(&lookup.data, &root, &list));
                if let Some(dir) = catalog.as_deref().and_then(Path::parent) {
                    std::fs::create_dir_all(dir)
                        .with_context(|| repograph_core::tr!("server.message_049", arg0 = dir.display()))?;
                }
                Ok((Target { root, config: None, catalog, read_only: false, judge: None }, None))
            })
            .await?;
            ws.activate(target, entry).await
        }
        .await,
    )
}

#[derive(Deserialize)]
struct Lock {
    read_only: bool,
}

async fn read_only(State(ws): Shared, body: Bytes) -> Response {
    reply(
        async {
            let Lock { read_only } = parse(&body)?;
            let active = ws.active();
            let mut target = active.target.clone();
            target.read_only = read_only;
            let lookup = ws.clone();
            let entry = match active.id {
                Some(id) => blocking(move || lookup.recents.find(&id)).await?,
                None => None,
            };
            ws.activate(target, entry).await
        }
        .await,
    )
}

async fn remove(State(ws): Shared, Segment(id): Segment<String>) -> Response {
    reply(
        blocking(move || {
            if ws.active().id.as_deref() == Some(id.as_str()) {
                return Err(Fault(
                    StatusCode::CONFLICT,
                    "conflict",
                    repograph_core::tr!("server.message_050").into(),
                )
                .into());
            }
            let (entry, index) = ws.recents.remove(&id)?.ok_or_else(not_listed)?;
            {
                let mut removed = ws.removed.lock().expect("removed projects");
                removed.retain(|(e, _)| text(e, "id") != Some(id.as_str()));
                removed.push((entry, index));
                let overflow = removed.len().saturating_sub(REMEMBERED);
                removed.drain(..overflow);
            }
            ws.listing()
        })
        .await,
    )
}

async fn restore(State(ws): Shared, Segment(id): Segment<String>) -> Response {
    reply(
        blocking(move || {
            let found = {
                let mut removed = ws.removed.lock().expect("removed projects");
                removed
                    .iter()
                    .position(|(e, _)| text(e, "id") == Some(id.as_str()))
                    .map(|at| removed.remove(at))
            };
            let (entry, index) = found.ok_or_else(|| missing(repograph_core::tr!("server.message_051")))?;
            ws.recents.restore(entry, index)?;
            ws.listing()
        })
        .await,
    )
}

#[derive(Deserialize)]
struct Place {
    path: Option<String>,
}

async fn browse(State(ws): Shared, Query(Place { path }): Query<Place>) -> Response {
    reply(
        blocking(move || {
            let start = match path.as_deref().map(str::trim).filter(|p| !p.is_empty()) {
                Some(p) => PathBuf::from(p),
                None => {
                    let root = ws.active().target.root;
                    root.parent().map(Path::to_path_buf).unwrap_or(root)
                }
            };
            projects::browse(&start)
        })
        .await,
    )
}

async fn forward(State(ws): Shared, req: Request) -> Response {
    let Active { app, router, .. } = ws.active();
    let stale = !matches!(*req.method(), Method::GET | Method::HEAD | Method::OPTIONS)
        && req
            .headers()
            .get(PROJECT_HEADER)
            .is_some_and(|v| v.as_bytes() != app.session().as_bytes());
    if stale {
        return Fault(
            StatusCode::CONFLICT,
            "project_switched",
            repograph_core::tr!("server.message_052").into(),
        )
        .into_response();
    }
    match router.oneshot(req).await {
        Ok(response) => response,
        Err(never) => match never {},
    }
}
