pub(crate) mod assistant;
pub(crate) mod assets;
pub(crate) mod catalog;
pub(crate) mod changes;
pub(crate) mod classification;
pub(crate) mod commit_notes;
pub(crate) mod docs;
pub(crate) mod drift;
pub(crate) mod files;
pub(crate) mod git;
pub(crate) mod hygiene;
pub(crate) mod judging;
pub(crate) mod manage;
pub(crate) mod modules;
pub(crate) mod meta;
pub(crate) mod overview;
pub(crate) mod plugins;
mod query;
pub(crate) mod refs;
pub(crate) mod search;
pub(crate) mod sets;
pub(crate) mod thumbs;
pub(crate) mod tools;
pub(crate) mod tree;
use crate::state::Generation;
use crate::{error::classify, state::App};
use anyhow::Result;
use axum::response::{IntoResponse, Response};
async fn run(
    app: App,
    work: impl FnOnce(&App, &Generation) -> anyhow::Result<Response> + Send + 'static,
) -> Response {
    access(app, false, work).await
}
async fn with_unit_refresh(
    app: App,
    work: impl FnOnce(&App, &Generation) -> Result<(Response, bool)> + Send + 'static,
) -> Response {
    #[derive(Clone)]
    struct MovedUnit;
    let response = access(app.clone(), true, move |app, i| {
        let (mut response, moved) = work(app, i)?;
        if moved {
            response.extensions_mut().insert(MovedUnit);
        }
        Ok(response)
    }).await;
    if response.extensions().get::<MovedUnit>().is_some() {
        app.refresh_after_move().await;
    }
    response
}
async fn access(
    app: App,
    exclusive: bool,
    work: impl FnOnce(&App, &Generation) -> Result<Response> + Send + 'static,
) -> Response {
    let result: Result<Response> = async {
        app.index().await?;
        let gate = app.0.taxonomy_gate.clone();
        let run = move || loop {
            let current = app.current_index();
            let _ = current.extracts.poll(&app, &current.repo);
            let synced = app.current_index();
            if std::sync::Arc::ptr_eq(&current.extracts, &synced.extracts) {
                return work(&app, &synced);
            }
        };
        fn worker<G: Send + 'static>(
            guard: G,
            run: impl FnOnce() -> Result<Response> + Send + 'static,
        ) -> tokio::task::JoinHandle<Result<Response>> {
            tokio::task::spawn_blocking(move || {
                let _guard = guard;
                run()
            })
        }
        if exclusive {
            worker(gate.write_owned().await, run)
        } else {
            worker(gate.read_owned().await, run)
        }
        .await?
    }
    .await;
    result.unwrap_or_else(|e| classify(e).into_response())
}
pub(crate) mod cleanup;
pub(crate) mod trash;
