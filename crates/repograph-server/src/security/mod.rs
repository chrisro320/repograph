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
pub(crate) fn check(port: u16, read_only: bool, req: &Request) -> Result<(), Fault> {
    let host = req
        .headers()
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if !host_check::valid(host, port) {
        return Err(Fault(
            StatusCode::FORBIDDEN,
            "bad_request",
            "untrusted Host".into(),
        ));
    }
    read_only::check(read_only, req, host)
}
pub(crate) async fn guard(State(app): State<App>, req: Request, next: Next) -> Response {
    if let Err(e) = check(app.0.port, app.0.read_only, &req) {
        return e.into_response();
    }
    next.run(req).await
}
pub(crate) async fn workspace_guard(State(port): State<u16>, req: Request, next: Next) -> Response {
    if let Err(e) = check(port, false, &req) {
        return e.into_response();
    }
    next.run(req).await
}
pub(crate) mod csp;
