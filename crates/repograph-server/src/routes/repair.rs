use super::{catalog::body, validate_repair_inputs, with_unit_refresh};
use crate::{error::{Fault, ok}, state::App};
use axum::{body::Bytes, extract::State, http::StatusCode, response::Response};
use repograph_core::hygiene::Repair;

pub(crate) async fn apply(State(app): State<App>, b: Bytes) -> Response {
    with_unit_refresh(app, move |app, i| {
        if app.0.read_only {
            return Err(Fault(StatusCode::FORBIDDEN, "read_only", repograph_core::tr!("cleanup.read_only")).into());
        }
        let request: Repair = body(&b)?;
        if matches!(request, Repair::Format { .. }) && !app.catalog_writable() {
            return Err(Fault(StatusCode::FORBIDDEN, "read_only", repograph_core::tr!("cleanup.read_only")).into());
        }
        let (settings, store) = app.cleanup_settings()?;
        let result = request.apply(i, settings, &store, &app.0.cache_dir, app.0.read_only, |repo| validate_repair_inputs(app, i, repo))?;
        Ok((ok(&result), true))
    }).await
}
