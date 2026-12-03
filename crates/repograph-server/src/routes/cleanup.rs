use super::{catalog::body, run};
use crate::{error::ok, state::App};
use axum::{body::Bytes, extract::State, response::Response};
use repograph_core::cleanup;
pub(crate) async fn plan(State(app): State<App>) -> Response {
    run(app, |app, i| {
        Ok(ok(&cleanup::plan(
            &i.repo,
            &i.refs,
            &app.catalog(i)?.read()?.1,
        )?))
    })
    .await
}
pub(crate) async fn apply(State(app): State<App>, b: Bytes) -> Response {
    let response = run(app.clone(), move |app, i| {
        let input = body(&b)?;
        let (settings, store) = app.cleanup_settings()?;
        Ok(ok(&cleanup::apply(&i.repo.root, settings, &store, input)?))
    })
    .await;
    if response.status().is_success() {
        app.refresh_after_move().await;
    }
    response
}
