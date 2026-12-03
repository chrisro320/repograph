use crate::error::Fault;
use axum::{
    extract::Request,
    http::{Method, StatusCode, header},
};
pub(super) fn check(read_only: bool, req: &Request, host: &str) -> Result<(), Fault> {
    if !matches!(*req.method(), Method::GET | Method::HEAD | Method::OPTIONS) {
        if read_only && !(req.method() == Method::POST && req.uri().path() == "/api/rescan") {
            return Err(Fault(
                StatusCode::FORBIDDEN,
                "read_only",
                "catalog writes are disabled".into(),
            ));
        }
        if let Some(origin) = req.headers().get(header::ORIGIN)
            && origin.as_bytes() != format!("http://{host}").as_bytes()
        {
            return Err(Fault(
                StatusCode::FORBIDDEN,
                "bad_request",
                "untrusted Origin".into(),
            ));
        }
        if !req
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|s| {
                s.split(';')
                    .next()
                    .unwrap_or("")
                    .trim()
                    .eq_ignore_ascii_case("application/json")
            })
        {
            return Err(Fault(
                StatusCode::BAD_REQUEST,
                "bad_request",
                "write requests require application/json".into(),
            ));
        }
    }
    Ok(())
}
