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

static DEFAULT_LOCALE: std::sync::LazyLock<repograph_core::i18n::Locale> = std::sync::LazyLock::new(repograph_core::i18n::current);
pub(crate) fn capture_default_locale() {
    std::sync::LazyLock::force(&DEFAULT_LOCALE);
}
pub(crate) fn request_locale(req: &Request) -> Option<repograph_core::i18n::Locale> {
    req.headers()
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .find(|(name, _)| *name == "repograph-locale")
        .and_then(|(_, value)| repograph_core::i18n::Locale::parse(value))
}
pub(crate) fn check(port: u16, read_only: bool, req: &Request) -> Result<(), Fault> {
    let default = *DEFAULT_LOCALE;
    repograph_core::i18n::set(request_locale(req).unwrap_or(default));
    let host = req
        .headers()
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if !host_check::valid(host, port) {
        return Err(Fault(
            StatusCode::FORBIDDEN,
            "bad_request",
            repograph_core::tr!("server.untrusted_host"),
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
