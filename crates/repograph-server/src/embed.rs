use crate::error::{classify, missing};
use axum::{
    body::Body,
    extract::OriginalUri,
    http::{Method, StatusCode, header},
    response::{IntoResponse, Response},
};
use repograph_core::paths::normalize;
use rust_embed::RustEmbed;
#[derive(RustEmbed)]
#[folder = "../../web/dist/"]
#[allow_missing = true]
struct Studio;
pub(crate) async fn frontend(OriginalUri(uri): OriginalUri, method: Method) -> Response {
    if uri.path() == "/api" || uri.path().starts_with("/api/") {
        return classify(missing(repograph_core::tr!("server.unknown_endpoint"))).into_response();
    }
    if method != Method::GET && method != Method::HEAD {
        return StatusCode::METHOD_NOT_ALLOWED.into_response();
    }
    let path = uri.path().trim_start_matches('/');
    let embedded = (!path.is_empty() && normalize(path).ok().is_some_and(|p| p == path))
        .then(|| Studio::get(path))
        .flatten()
        .map(|f| (path, f))
        .or_else(|| Studio::get("index.html").map(|f| ("index.html", f)));
    match embedded {Some((path,f))=>{let body=match f.data{std::borrow::Cow::Borrowed(b)=>Body::from(b),std::borrow::Cow::Owned(v)=>Body::from(v)}; ([(header::CONTENT_TYPE,mime_guess::from_path(path).first_or_octet_stream().to_string())],body).into_response()},
        None=>([(header::CONTENT_TYPE,"text/html; charset=utf-8")],"<!doctype html><title>Repograph</title><h1>UI not built</h1><p>Build the web app in web/ and rebuild repograph.</p>").into_response()}
}
