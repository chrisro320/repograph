use super::{catalog::body, run};
use crate::{error::ok, state::App};
use axum::{body::Bytes, extract::State, http::StatusCode, response::Response};
use repograph_core::cleanup;
pub(crate) async fn plan(State(app): State<App>) -> Response {
    run(app, |app, i| {
        Ok(ok(&cleanup::plan(
            &i.repo,
            &i.refs,
            &app.read_catalog(i)?.1,
        )?))
    })
    .await
}
pub(crate) async fn discard(State(app): State<App>, b: Bytes) -> Response {
    let response = run(app.clone(), move |app, i| {
        let input = body(&b)?;
        let (settings, store) = app.cleanup_settings()?;
        Ok(ok(&cleanup::discard(&i.repo.root, settings, &store, input)?))
    })
    .await;
    if response.status().is_success() || response.status() == StatusCode::INTERNAL_SERVER_ERROR {
        app.refresh_after_move().await;
    }
    response
}
pub(crate) async fn apply(State(app): State<App>, b: Bytes) -> Response {
    let response = run(app.clone(), move |app, i| {
        let input = body(&b)?;
        i.extracts.poll(app, &i.repo)?;
        if i.extracts.running() || !std::sync::Arc::ptr_eq(&i.contributions, &app.current_index().contributions) {
            return Err(repograph_core::error::conflict(repograph_core::tr!("server.message_072")));
        }
        let (settings, store) = app.cleanup_settings()?;
        Ok(ok(&cleanup::apply(&i.repo.root, settings, &store, input)?))
    })
    .await;
    if response.status().is_success() || response.status() == StatusCode::INTERNAL_SERVER_ERROR {
        app.refresh_after_move().await;
    }
    response
}
