pub(crate) mod assets;
pub(crate) mod catalog;
pub(crate) mod classification;
pub(crate) mod docs;
pub(crate) mod files;
pub(crate) mod git;
pub(crate) mod hygiene;
pub(crate) mod meta;
pub(crate) mod overview;
mod query;
pub(crate) mod refs;
pub(crate) mod sets;
pub(crate) mod thumbs;
pub(crate) mod tree;
use crate::state::Generation;
use crate::{error::classify, state::App};
use axum::response::{IntoResponse, Response};
use std::sync::Arc;
/// Get the published generation, then perform synchronous core I/O and serialization away from Tokio workers.
async fn run(
    app: App,
    work: impl FnOnce(&App, &Generation) -> anyhow::Result<Response> + Send + 'static,
) -> Response {
    let result: anyhow::Result<Response> = async {
        let i: Arc<Generation> = app.index().await?;
        tokio::task::spawn_blocking(move || work(&app, &i)).await?
    }
    .await;
    result.unwrap_or_else(|e| classify(e).into_response())
}
pub(crate) mod cleanup;
pub(crate) mod trash;
