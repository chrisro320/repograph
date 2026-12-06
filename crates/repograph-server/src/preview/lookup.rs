use super::{Process, Reply, missing_requirement, unregistered};
use crate::{error::{classify, ok}, routes::tools::protocol::Registry, state::App};
use anyhow::Result;
use axum::extract::{Query, State, rejection::QueryRejection};
use repograph_core::{
    error::{invalid, unavailable},
    preview::{EnabledPreviewers, LookupTarget, OUTSIDE_PROJECT, PreviewScenes, cache_directory},
};
use serde::Deserialize;

#[derive(Deserialize)]
pub(crate) struct SceneQuery {
    path: String,
}

#[derive(Deserialize)]
pub(crate) struct CandidateQuery {
    target: String,
    q: Option<String>,
}

pub(crate) async fn scenes(State(app): State<App>, query: Result<Query<SceneQuery>, QueryRejection>) -> Reply {
    let Query(SceneQuery { path }) = query.map_err(|_| classify(invalid("請指定要在遊戲裡試看的檔案。")))?;
    find_scenes(app, path).await.map(|scenes| ok(&scenes)).map_err(classify)
}

async fn find_scenes(app: App, path: String) -> Result<PreviewScenes> {
    let repo = app.0.preview.root.clone();
    let (repo, target) = tokio::task::spawn_blocking(move || {
        let target = LookupTarget::locate(&repo, &path)?;
        Ok::<_, anyhow::Error>((repo, target))
    }).await??;
    let registry = Registry::load().await.map_err(|e| unavailable(e.2))?;
    if registry.previewers.is_empty() {
        return Err(unregistered());
    }
    let enabled = tokio::task::spawn_blocking(EnabledPreviewers::load).await?
        .map_err(|_| unavailable("無法讀取場景預覽的設定，請檢查本機設定檔。"))?;
    let mut previewers = registry.previewers.into_iter().filter(|(id, _)| enabled.contains(&repo, id)).peekable();
    if previewers.peek().is_none() {
        return Err(unavailable("此專案尚未啟用場景預覽外掛。請到設定的「場景預覽外掛」啟用。"));
    }
    let cache = cache_directory(&repo, &app.0.cache_dir)?;
    let mut outside_project = false;
    let mut describe_error = None;
    let mut requirement_error = None;
    for (id, program) in previewers {
        let desc = match Process::describe(&cache, &id, &program).await {
            Ok(desc) => desc,
            Err(error) => {
                describe_error.get_or_insert(error);
                continue;
            }
        };
        if !target.supports(&desc) {
            continue;
        }
        if let Some(error) = missing_requirement(&desc) {
            requirement_error.get_or_insert(error);
            continue;
        }
        let Some(project) = target.project(&repo, &desc.root_marker) else {
            outside_project = true;
            continue;
        };
        let paths = Process::scenes(&cache, &id, &program, &project.root, &project.target).await?;
        return tokio::task::spawn_blocking(move || project.scenes(&repo, id, target, &desc, &paths)).await?;
    }
    if outside_project {
        return Err(invalid(OUTSIDE_PROJECT));
    }
    Err(requirement_error.or(describe_error).unwrap_or_else(|| {
        unavailable("已啟用的場景預覽外掛不支援這個檔案格式。請在設定確認外掛支援的格式。")
    }))
}

pub(crate) async fn candidates(State(app): State<App>, query: Result<Query<CandidateQuery>, QueryRejection>) -> Reply {
    async {
        let Query(CandidateQuery { target, q }) = query.map_err(|_| invalid("請指定要試換的檔案。"))?;
        let index = app.index().await?;
        tokio::task::spawn_blocking(move || {
            let target = LookupTarget::locate(&index.repo.root, &target)?;
            let prints = q.is_none().then(|| index.fingerprints.view());
            Ok(ok(&target.candidates(&index.repo, prints.as_deref(), q.as_deref())))
        }).await?
    }.await.map_err(classify)
}
