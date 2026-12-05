pub(crate) mod assets;
pub(crate) mod catalog;
pub(crate) mod classification;
pub(crate) mod docs;
pub(crate) mod files;
pub(crate) mod git;
pub(crate) mod hygiene;
pub(crate) mod manage;
pub(crate) mod meta;
pub(crate) mod overview;
mod query;
pub(crate) mod refs;
pub(crate) mod sets;
pub(crate) mod thumbs;
pub(crate) mod tools;
pub(crate) mod tree;
use crate::state::Generation;
use crate::{error::classify, state::App};
use anyhow::Result;
use axum::response::{IntoResponse, Response};
/// Get the published generation, then perform synchronous core I/O and serialization away from Tokio workers.
async fn run(
    app: App,
    work: impl FnOnce(&App, &Generation) -> anyhow::Result<Response> + Send + 'static,
) -> Response {
    access(app, false, work).await
}
/// Publish filesystem changes after releasing the write gate. A catalog-only undo or no-op stays local.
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
        app.index().await?; // Never hold the edit gate while waiting for the initial scan.
        let gate = app.0.taxonomy_gate.clone();
        let run = move || work(&app, &app.current_index());
        // Keep the permit with the transaction even if the HTTP client disconnects.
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
