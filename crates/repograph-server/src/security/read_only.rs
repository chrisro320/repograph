use crate::error::Fault;
use axum::{
    extract::Request,
    http::{Method, StatusCode, header},
};
pub(super) fn check(read_only: bool, req: &Request, host: &str) -> Result<(), Fault> {
    if !matches!(*req.method(), Method::GET | Method::HEAD | Method::OPTIONS) {
        let path = req.uri().path();
        let tool_test = path
            .strip_prefix("/api/tools/")
            .and_then(|tail| tail.strip_suffix("/test"))
            .is_some_and(|id| !id.is_empty() && !id.contains('/'));
        let assistant = path.starts_with("/api/assistant-sessions/") || path == "/api/assistant-topics" || path.starts_with("/api/assistant-topics/") || path == "/api/git/note" || path.strip_prefix("/api/assistants/").and_then(|tail| tail.strip_suffix("/sessions")).is_some_and(|id| !id.is_empty() && !id.contains('/'));
        let suggestion = req.method() == Method::PUT && path.strip_prefix("/api/packs/")
            .and_then(|s| s.strip_suffix("/suggestion")).is_some_and(|id| !id.is_empty() && !id.contains('/'));
        let discard_plan = req.method() == Method::DELETE && path.strip_prefix("/api/plans/")
            .is_some_and(|id| !id.is_empty() && !id.contains('/'));
        let media_preference = req.method() == Method::PUT && path == "/api/project/linked-media";
        if read_only && !assistant && !suggestion && !media_preference && !discard_plan && !(req.method() == Method::POST && (matches!(path, "/api/rescan" | "/api/search/rerank") || tool_test)) {
            return Err(Fault(
                StatusCode::FORBIDDEN,
                "read_only",
                repograph_core::tr!("server.message_123").into(),
            ));
        }
        if let Some(origin) = req.headers().get(header::ORIGIN)
            && origin.as_bytes() != format!("http://{host}").as_bytes()
        {
            return Err(Fault(
                StatusCode::FORBIDDEN,
                "bad_request",
                repograph_core::tr!("server.untrusted_origin"),
            ));
        }
        let importing = path == "/api/assets/import" && req.method() == Method::POST;
        let content_type = if importing { "multipart/form-data" } else { "application/json" };
        if importing && !req.headers().contains_key(header::IF_MATCH) {
            return Err(Fault(StatusCode::BAD_REQUEST, "bad_request", repograph_core::tr!("server.invalid_if_match").into()));
        }
        if !req.headers().get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|s| s.split(';').next().unwrap_or("").trim().eq_ignore_ascii_case(content_type))
        {
            return Err(Fault(
                StatusCode::BAD_REQUEST,
                "bad_request",
                if importing { repograph_core::tr!("import.invalid") } else { repograph_core::tr!("server.json_required") },
            ));
        }
    }
    Ok(())
}
