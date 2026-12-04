use crate::state::App;
use axum::{extract::State, response::Response};
pub(crate) async fn get(State(app): State<App>) -> Response {
    app.meta().await
}
pub(crate) async fn rescan(State(app): State<App>) -> Response {
    app.manual_rescan();
    app.meta().await
}
