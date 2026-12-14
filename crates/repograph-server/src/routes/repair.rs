use super::{catalog::body, validate_repair_inputs, with_unit_refresh};
use crate::{error::{Fault, ok}, state::App};
use axum::{body::Bytes, extract::State, http::StatusCode, response::Response};
use repograph_core::hygiene::Repair;
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Many { items: Vec<Repair> }

fn repair<T: serde::Serialize + 'static>(app: App, b: Bytes, read: fn(&Bytes) -> anyhow::Result<Vec<Repair>>,
    finish: fn(repograph_core::hygiene::RepairBatch) -> T) -> impl Future<Output = Response> {
    with_unit_refresh(app, move |app, i| {
        let denied = || Fault(StatusCode::FORBIDDEN, "read_only", repograph_core::tr!("cleanup.read_only"));
        if app.0.read_only { return Err(denied().into()); }
        let requests = read(&b)?;
        if requests.iter().any(|r| matches!(r, Repair::Format { .. })) && !app.catalog_writable() { return Err(denied().into()); }
        let (settings, store) = app.cleanup_settings()?;
        let result = Repair::apply_all(&requests, i, settings, &store, &app.0.cache_dir, app.0.read_only, |repo| validate_repair_inputs(app, i, repo))?;
        Ok((ok(&finish(result)), true))
    })
}

pub(crate) async fn apply(State(app): State<App>, b: Bytes) -> Response {
    repair(app, b, |b| Ok(vec![body(b)?]), |done| done.change).await
}

pub(crate) async fn apply_many(State(app): State<App>, b: Bytes) -> Response {
    repair(app, b, |b| Ok(body::<Many>(b)?.items), |done| done).await
}
