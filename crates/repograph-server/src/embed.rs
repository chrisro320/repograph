use crate::error::{classify, missing};
use axum::{
    body::Body,
    extract::OriginalUri,
    http::{HeaderMap, Method, StatusCode, header},
    response::{IntoResponse, Response},
};
use repograph_core::paths::normalize;
use rust_embed::RustEmbed;
#[derive(RustEmbed)]
#[folder = "../../web/dist/"]
#[allow_missing = true]
struct Studio;
pub(crate) async fn frontend(
    OriginalUri(uri): OriginalUri,
    method: Method,
    headers: HeaderMap,
) -> Response {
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
    match embedded {
        Some((path, f)) => {
            let etag = format!("\"{}\"", hex::encode(f.metadata.sha256_hash()));
            let cache_control = if path == "index.html" {
                Some("no-cache")
            } else if hashed_asset(path) {
                Some("public, max-age=31536000, immutable")
            } else {
                None
            };
            let not_modified = headers
                .get_all(header::IF_NONE_MATCH)
                .iter()
                .filter_map(|value| value.to_str().ok())
                .flat_map(|value| value.split(','))
                .map(str::trim)
                .any(|value| value == "*" || value.strip_prefix("W/").unwrap_or(value) == etag);
            let mut response = Response::builder()
                .header(header::CONTENT_TYPE, mime_guess::from_path(path).first_or_octet_stream().as_ref())
                .header(header::ETAG, etag);
            if let Some(cache_control) = cache_control {
                response = response.header(header::CACHE_CONTROL, cache_control);
            }
            if not_modified {
                response.status(StatusCode::NOT_MODIFIED).body(Body::empty()).unwrap()
            } else {
                let body = if method == Method::HEAD {
                    response = response.header(header::CONTENT_LENGTH, f.data.len());
                    Body::empty()
                } else {
                    match f.data {
                        std::borrow::Cow::Borrowed(b) => Body::from(b),
                        std::borrow::Cow::Owned(v) => Body::from(v),
                    }
                };
                response.body(body).unwrap()
            }
        }
        None => (
            [
                (header::CONTENT_TYPE, "text/html; charset=utf-8"),
                (header::CACHE_CONTROL, "no-cache"),
            ],
            "<!doctype html><title>Repograph</title><h1>UI not built</h1><p>Build the web app in web/ and rebuild repograph.</p>",
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_content_hashed_assets_are_immutable() {
        assert!(hashed_asset("assets/main-aB3_x-9Z.js"));
        assert!(hashed_asset("assets/nested/main-aB3_x-9Z.css"));
        assert!(!hashed_asset("main-aB3_x-9Z.js"));
        assert!(!hashed_asset("assets/main.js"));
        assert!(!hashed_asset("assets/main-short.js"));
        assert!(!hashed_asset("assets/main-aB3_x-9Z"));
    }

    #[tokio::test]
    async fn embedded_files_revalidate_and_fallback_remains_uncached() {
        let empty = HeaderMap::new();
        let index = frontend(
            OriginalUri("/".parse().unwrap()),
            Method::GET,
            empty.clone(),
        )
        .await;
        assert_eq!(index.status(), StatusCode::OK);
        assert_eq!(index.headers()[header::CACHE_CONTROL], "no-cache");
        if Studio::get("index.html").is_none() {
            assert!(index.headers().get(header::ETAG).is_none());
            return;
        }

        let etag = index.headers()[header::ETAG].clone();
        let head = frontend(
            OriginalUri("/".parse().unwrap()),
            Method::HEAD,
            empty.clone(),
        )
        .await;
        assert_eq!(
            head.headers()[header::CONTENT_LENGTH],
            Studio::get("index.html").unwrap().data.len().to_string()
        );
        let mut conditional = HeaderMap::new();
        conditional.insert(
            header::IF_NONE_MATCH,
            format!("\"different\", W/{}", etag.to_str().unwrap())
                .parse()
                .unwrap(),
        );
        let unchanged = frontend(OriginalUri("/".parse().unwrap()), Method::GET, conditional).await;
        assert_eq!(unchanged.status(), StatusCode::NOT_MODIFIED);
        assert_eq!(unchanged.headers()[header::ETAG], etag);
        assert_eq!(unchanged.headers()[header::CACHE_CONTROL], "no-cache");

        let fallback = frontend(
            OriginalUri("/missing-page".parse().unwrap()),
            Method::GET,
            empty.clone(),
        )
        .await;
        assert_eq!(fallback.headers()[header::ETAG], etag);
        assert_eq!(fallback.headers()[header::CACHE_CONTROL], "no-cache");
        let api = frontend(
            OriginalUri("/api/unknown".parse().unwrap()),
            Method::GET,
            empty.clone(),
        )
        .await;
        assert_eq!(api.status(), StatusCode::NOT_FOUND);
        let method = frontend(
            OriginalUri("/".parse().unwrap()),
            Method::POST,
            empty.clone(),
        )
        .await;
        assert_eq!(method.status(), StatusCode::METHOD_NOT_ALLOWED);

        if Studio::get("theme.js").is_some() {
            let theme = frontend(
                OriginalUri("/theme.js".parse().unwrap()),
                Method::GET,
                empty.clone(),
            )
            .await;
            assert!(theme.headers().get(header::CACHE_CONTROL).is_none());
            assert!(theme.headers().get(header::ETAG).is_some());
        }

        if let Some(path) = Studio::iter().find(|path| hashed_asset(path)) {
            let uri = format!("/{path}").parse().unwrap();
            let asset = frontend(OriginalUri(uri), Method::GET, empty.clone()).await;
            assert_eq!(
                asset.headers()[header::CACHE_CONTROL],
                "public, max-age=31536000, immutable"
            );
            let mut conditional = HeaderMap::new();
            conditional.insert(header::IF_NONE_MATCH, asset.headers()[header::ETAG].clone());
            let uri = format!("/{path}").parse().unwrap();
            let unchanged = frontend(OriginalUri(uri), Method::HEAD, conditional).await;
            assert_eq!(unchanged.status(), StatusCode::NOT_MODIFIED);
            assert_eq!(
                unchanged.headers()[header::CACHE_CONTROL],
                "public, max-age=31536000, immutable"
            );
        }
    }
}

fn hashed_asset(path: &str) -> bool {
    let Some(filename) = path
        .strip_prefix("assets/")
        .and_then(|p| p.rsplit('/').next())
    else {
        return false;
    };
    let Some((stem, _)) = filename.rsplit_once('.') else {
        return false;
    };
    let bytes = stem.as_bytes();
    bytes.len() > 8
        && bytes[bytes.len() - 9] == b'-'
        && bytes[bytes.len() - 8..]
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || matches!(*b, b'_' | b'-'))
}
