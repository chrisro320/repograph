use super::{catalog::body, run};
use crate::{error::ok, state::App};
use axum::{body::Bytes, extract::State, response::Response};
use repograph_core::cleanup;
use serde::Serialize;
#[derive(Serialize)]
struct Purged {
    purged: String,
}
pub(crate) async fn list(State(app): State<App>) -> Response {
    run(app, |_, i| Ok(ok(&cleanup::list(&i.repo.root)?))).await
}
pub(crate) async fn restore(State(app): State<App>, b: Bytes) -> Response {
    let response = run(app.clone(), move |app, i| {
        let input = body(&b)?;
        let (cfg, store) = app.cleanup_settings()?;
        Ok(ok(&cleanup::restore(&i.repo.root, &cfg, &store, input)?))
    })
    .await;
    if response.status().is_success() {
        app.refresh_after_move().await;
    }
    response
}
pub(crate) async fn purge(State(app): State<App>, b: Bytes) -> Response {
    run(app, move |app, i| {
        let input = body(&b)?;
        let (_, store) = app.cleanup_settings()?;
        Ok(ok(&Purged {
            purged: cleanup::purge(&i.repo.root, &store, input)?,
        }))
    })
    .await
}
