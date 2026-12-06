mod lookup;
mod process;
mod session;
mod writes;

pub(crate) use lookup::{candidates, scenes};
pub(crate) use writes::{apply, swaps, undo};

use crate::{error::{Fault, classify, ok}, routes::tools::protocol::Registry, state::App};
use anyhow::Result;
use axum::{
    body::Bytes,
    extract::{Query, State, rejection::QueryRejection},
    http::header,
    response::{IntoResponse, Response},
};
use process::Process;
use repograph_core::{
    error::{invalid, missing, unavailable},
    preview::{EnabledPreviewers, PreviewRun, PreviewRunState, PreviewSession, PreviewStatus, PreviewerDescription, PreviewerInfo, Scene, TrialFiles, cache_directory, read_frame},
};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::json;
use session::{Handle, Operation, Request, closed_session};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex, atomic::{AtomicU64, Ordering}},
    time::Duration,
};
use tokio::{sync::oneshot, task::JoinSet};

pub(crate) struct Preview {
    root: PathBuf,
    transition: tokio::sync::Mutex<()>,
    session: Mutex<Option<Handle>>,
    versions: Arc<AtomicU64>,
    scene_cache: Mutex<lookup::SceneCache>,
}

impl Preview {
    pub(crate) fn new(root: PathBuf) -> Self {
        Self {
            root,
            transition: tokio::sync::Mutex::new(()),
            session: Mutex::new(None),
            versions: Arc::default(),
            scene_cache: Mutex::default(),
        }
    }
}

type Reply = Result<Response, Fault>;

#[derive(Deserialize)]
struct EnableInput {
    previewer: String,
    enabled: bool,
}

#[derive(Deserialize)]
struct OpenInput {
    previewer: String,
    scene: String,
}

#[derive(Deserialize)]
struct TrialInput {
    candidate: String,
    target: String,
}

#[derive(Deserialize)]
struct SelectInput {
    key: String,
}

#[derive(Deserialize)]
pub(crate) struct SessionQuery {
    after: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum FrameKind {
    Still,
    Live,
}

#[derive(Deserialize)]
pub(crate) struct FrameQuery {
    trial: u64,
    kind: FrameKind,
}

fn input<T: DeserializeOwned>(body: &Bytes) -> Result<T> {
    serde_json::from_slice(body).map_err(|_| invalid("場景預覽的請求格式不正確。"))
}

pub(crate) async fn status(State(app): State<App>) -> Reply {
    async {
        let registry = Registry::load().await?;
        let enabled = tokio::task::spawn_blocking(EnabledPreviewers::load).await??;
        build_status(&app, registry, &enabled).await
    }.await.map_err(classify)
}

pub(crate) async fn enable(State(app): State<App>, body: Bytes) -> Reply {
    async {
        let request: EnableInput = input(&body)?;
        let registry = Registry::load().await?;
        if !registry.previewers.contains_key(&request.previewer) {
            return Err(unregistered());
        }
        let root = app.0.preview.root.clone();
        let enabled = tokio::task::spawn_blocking(move || EnabledPreviewers::set(&root, request.previewer, request.enabled)).await??;
        build_status(&app, registry, &enabled).await
    }.await.map_err(classify)
}

async fn build_status(app: &App, registry: Registry, enabled: &EnabledPreviewers) -> Result<Response> {
    let preview = &app.0.preview;
    let mut jobs = JoinSet::new();
    if !registry.previewers.is_empty() {
        let cache = Arc::new(cache_directory(&preview.root, &app.0.cache_dir)?);
        for (id, program) in registry.previewers {
            let enabled = enabled.contains(&preview.root, &id);
            let cache = cache.clone();
            jobs.spawn(async move {
                let (description, error) = match Process::describe(&cache, &id, &program).await {
                    Ok(description) => (Some(description), None),
                    Err(e) => (None, Some(e.to_string())),
                };
                PreviewerInfo { id, enabled, description, error }
            });
        }
    }
    let mut previewers = Vec::with_capacity(jobs.len());
    while let Some(entry) = jobs.join_next().await {
        previewers.push(entry?);
    }
    previewers.sort_unstable_by(|a, b| a.id.cmp(&b.id));
    Ok(ok(&PreviewStatus { previewers, read_only: app.0.read_only }))
}

pub(crate) async fn open(State(app): State<App>, body: Bytes) -> Reply {
    let request: OpenInput = input(&body).map_err(classify)?;
    tokio::spawn(open_session(app, request)).await.map_err(|e| classify(e.into()))?.map_err(classify)
}

async fn open_session(app: App, request: OpenInput) -> Result<Response> {
    {
        let preview = &app.0.preview;
        let _transition = preview.transition.lock().await;
        let program = Registry::load().await.map_err(|e| unavailable(e.2))?.previewers.remove(&request.previewer).ok_or_else(unregistered)?;
        let enabled = tokio::task::spawn_blocking(EnabledPreviewers::load).await??;
        if !enabled.contains(&preview.root, &request.previewer) {
            return Err(unavailable("此專案尚未啟用這個場景預覽外掛。請到設定的「場景預覽外掛」啟用。"));
        }
        let cache = cache_directory(&preview.root, &app.0.cache_dir)?;
        let desc = Process::describe(&cache, &request.previewer, &program).await?;
        if let Some(error) = missing_requirement(&desc) {
            return Err(error);
        }
        let root = preview.root.clone();
        let (root, scene, desc) = tokio::task::spawn_blocking(move || {
            let scene = Scene::locate(&root, &request.scene, &desc)?;
            Ok::<_, anyhow::Error>((root, scene, desc))
        }).await??;
        close_slot(preview).await;
        let id = request.previewer;
        let (files, scene, desc, cache, id) = tokio::task::spawn_blocking(move || {
            let files = TrialFiles::open(root, &cache, &id, &scene, &desc)?;
            Ok::<_, anyhow::Error>((files, scene, desc, cache, id))
        }).await??;
        let (process, events) = Process::session(&cache, &id, &program)?;
        let state = PreviewSession {
            id: files.id().into(),
            version: preview.versions.fetch_add(1, Ordering::Relaxed) + 1,
            previewer: id,
            label: desc.label,
            scene: scene.path,
            root: scene.root,
            target_extensions: desc.target_extensions,
            target: None,
            width: desc.width,
            height: desc.height,
            original: Default::default(),
            candidates: Vec::new(),
            current: PreviewRun { trial: 0, key: "original".into(), state: PreviewRunState::Loading, message: None },
            shown: None,
            applicable: false,
            fatal: None,
            read_only: app.0.read_only,
        };
        let (handle, opened) = session::start(process, events, files, &scene.relative, state, preview.versions.clone()).await?;
        *preview.session.lock().unwrap() = Some(handle);
        Ok(ok(&opened))
    }
}

pub(crate) async fn get(State(app): State<App>, query: Result<Query<SessionQuery>, QueryRejection>) -> Reply {
    let Query(query) = query.map_err(|_| classify(invalid("場景預覽的版本號不正確。")))?;
    let mut receiver = {
        let session = app.0.preview.session.lock().unwrap();
        let Some(session) = session.as_ref() else { return Ok(ok(&json!(null))) };
        session.touch();
        session.status.clone()
    };
    if let Some(after) = query.after {
        let wait = receiver.wait_for(|state| state.as_ref().is_none_or(|value| value.version > after));
        let _ = tokio::time::timeout(Duration::from_secs(15), wait).await;
    }
    Ok(ok(&*receiver.borrow()))
}

pub(crate) async fn close(State(app): State<App>) -> Reply {
    tokio::spawn(async move {
        let preview = &app.0.preview;
        let _transition = preview.transition.lock().await;
        ok(&json!({ "closed": close_slot(preview).await }))
    }).await.map_err(|e| classify(e.into()))
}

async fn close_slot(preview: &Preview) -> bool {
    let slot = preview.session.lock().unwrap().take();
    if let Some(mut handle) = slot { handle.close().await } else { false }
}

pub(crate) async fn trial(State(app): State<App>, body: Bytes) -> Reply {
    let TrialInput { candidate, target } = input(&body).map_err(classify)?;
    execute(&app, Operation::Trial { target, candidate }).await.map_err(classify)
}

pub(crate) async fn select(State(app): State<App>, body: Bytes) -> Reply {
    let SelectInput { key } = input(&body).map_err(classify)?;
    execute(&app, Operation::Select { key }).await.map_err(classify)
}

async fn execute(app: &App, operation: Operation) -> Result<Response> {
    let requests = requests(app)?;
    let (reply, response) = oneshot::channel();
    requests.send(Request::Show { operation, reply }).await.map_err(|_| closed_session())?;
    Ok(ok(&response.await.map_err(|_| closed_session())??))
}

fn requests(app: &App) -> Result<tokio::sync::mpsc::Sender<Request>> {
    let session = app.0.preview.session.lock().unwrap();
    let session = session.as_ref().ok_or_else(closed_session)?;
    if let Some(fatal) = session.status.borrow().as_ref().and_then(|state| state.fatal.clone()) {
        return Err(unavailable(fatal));
    }
    session.touch();
    Ok(session.requests.clone())
}

pub(crate) async fn frame(State(app): State<App>, query: Result<Query<FrameQuery>, QueryRejection>) -> Reply {
    async {
        let Query(FrameQuery { trial, kind }) = query.map_err(|_| invalid("請指定正確的場景預覽畫面。"))?;
        let frames = {
            let session = app.0.preview.session.lock().unwrap();
            let session = session.as_ref().ok_or_else(closed_session)?;
            session.touch();
            session.frames.clone()
        };
        let bytes = tokio::task::spawn_blocking(move || read_frame(&frames, trial, matches!(kind, FrameKind::Live)))
            .await?.map_err(|_| missing("場景預覽畫面尚未就緒。"))?;
        Ok(([(header::CONTENT_TYPE, "image/jpeg"), (header::CACHE_CONTROL, "no-store")], bytes).into_response())
    }.await.map_err(classify)
}

fn missing_requirement(desc: &PreviewerDescription) -> Option<anyhow::Error> {
    let requirement = desc.requirements.iter().find(|requirement| !requirement.ok)?;
    let fix = requirement.fix.as_deref().unwrap_or("請確認外掛需要的元件都已安裝。");
    Some(unavailable(format!("缺少場景預覽所需的「{}」。{fix}", requirement.label)))
}

fn unregistered() -> anyhow::Error {
    unavailable("本機未登記這個場景預覽外掛。請在 tools.toml 加入 [previewers.名稱] 和執行檔的絕對路徑。")
}
