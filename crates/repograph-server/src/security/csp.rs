use axum::http::{HeaderMap, HeaderValue, header};
pub(crate) fn protect(h: &mut HeaderMap) {
    h.insert(header::CONTENT_SECURITY_POLICY,HeaderValue::from_static("sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'"));
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
}
