pub(crate) mod access;
mod host_check;
pub(crate) mod path_guard;
mod read_only;
use crate::{error::Fault, state::App};
use axum::{
    extract::{Request, State},
    http::{StatusCode, header},
    middleware::Next,
    response::{IntoResponse, Response},
};
pub(crate) async fn guard(State(app): State<App>, req: Request, next: Next) -> Response {
    let host = req
        .headers()
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if !host_check::valid(host, app.0.port) {
        return Fault(
            StatusCode::FORBIDDEN,
            "bad_request",
            "untrusted Host".into(),
        )
        .into_response();
    }
    if let Err(e) = read_only::check(app.0.read_only, &req, host) {
        return e.into_response();
    }
    next.run(req).await
}
pub(crate) mod csp;
