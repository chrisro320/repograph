use super::run;
use crate::{error::ok, state::App};
use axum::{extract::State, response::Response};
pub(crate) async fn get(State(app): State<App>) -> Response {
    run(app, |_, i| Ok(ok(&i.hygiene.snapshot()))).await
}
