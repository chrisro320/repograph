use super::{Reply, input, requests, session::{Request, stale_trial}};
use crate::{error::{classify, ok}, state::App};
use anyhow::Result;
use axum::{body::Bytes, extract::{Query, State, rejection::QueryRejection}, response::Response};
use repograph_core::{error::invalid, preview::{PreviewSwap, list_swaps, undo_swap}};
use serde::{Deserialize, Serialize};
use tokio::sync::oneshot;

#[derive(Deserialize)]
struct ApplyInput {
    trial: u64,
}

#[derive(Deserialize)]
struct UndoInput {
    swap_id: String,
}

#[derive(Deserialize)]
pub(crate) struct SwapQuery {
    target: Option<String>,
}

#[derive(Serialize)]
struct WriteResult {
    swap: PreviewSwap,
    refreshed: bool,
    refresh_error: Option<String>,
}

pub(crate) async fn apply(State(app): State<App>, body: Bytes) -> Reply {
    let request: ApplyInput = input(&body).map_err(classify)?;
    tokio::spawn(async move {
        let sender = requests(&app).map_err(|_| stale_trial())?;
        let (reply, outcome) = oneshot::channel();
        sender.send(Request::Apply { trial: request.trial, catalog: app.catalog_path().into(), reply })
            .await.map_err(|_| stale_trial())?;
        let swap = outcome.await.map_err(|_| stale_trial())??;
        Ok(complete(swap, app.refresh_after_swap()).await)
    }).await.map_err(|e| classify(e.into()))?.map_err(classify)
}

pub(crate) async fn undo(State(app): State<App>, body: Bytes) -> Reply {
    let request: UndoInput = input(&body).map_err(classify)?;
    tokio::spawn(async move {
        let root = app.0.preview.root.clone();
        let catalog = app.catalog_path().to_owned();
        let swap = tokio::task::spawn_blocking(move || undo_swap(&root, &catalog, &request.swap_id)).await??;
        if let Ok(sender) = requests(&app) {
            let (acknowledged, done) = oneshot::channel();
            if sender.send(Request::Undone { swap_id: swap.id.clone(), acknowledged }).await.is_ok() {
                let _ = done.await;
            }
        }
        Ok(complete(swap, app.refresh_after_swap()).await)
    }).await.map_err(|e| classify(e.into()))?.map_err(classify)
}

pub(crate) async fn swaps(State(app): State<App>, query: Result<Query<SwapQuery>, QueryRejection>) -> Reply {
    async {
        let Query(query) = query.map_err(|_| invalid("請指定專案內的試換目標檔案。"))?;
        let root = app.0.preview.root.clone();
        let read_only = app.0.read_only;
        let list = tokio::task::spawn_blocking(move || list_swaps(&root, query.target.as_deref(), read_only)).await??;
        Ok(ok(&list))
    }.await.map_err(classify)
}

async fn complete(swap: PreviewSwap, refresh: impl Future<Output = Result<()>>) -> Response {
    let refresh_error = refresh.await.err().map(|e| e.to_string());
    ok(&WriteResult { refreshed: refresh_error.is_none(), swap, refresh_error })
}
