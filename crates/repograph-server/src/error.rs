use axum::{
    http::{StatusCode, header},
    response::{IntoResponse, Response},
};
use repograph_core::error::DomainError;
use serde::Serialize;
use serde_json::json;
#[derive(Debug)]
pub(crate) struct Fault(
    pub(crate) StatusCode,
    pub(crate) &'static str,
    pub(crate) String,
);
impl std::fmt::Display for Fault {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.2)
    }
}
impl std::error::Error for Fault {}
impl IntoResponse for Fault {
    fn into_response(self) -> Response {
        json_response(self.0, &json!({"error":{"code":self.1,"message":self.2}}))
    }
}
pub(crate) fn bad(s: impl Into<String>) -> anyhow::Error {
    Fault(StatusCode::BAD_REQUEST, "bad_request", s.into()).into()
}
pub(crate) fn missing(s: impl Into<String>) -> anyhow::Error {
    Fault(StatusCode::NOT_FOUND, "not_found", s.into()).into()
}
pub(crate) fn classify(e: anyhow::Error) -> Fault {
    if e.is::<Fault>() {
        return e.downcast::<Fault>().unwrap();
    }
    let (s, k) = match e.downcast_ref::<DomainError>() {
        Some(DomainError::BadPath(_)) => (StatusCode::BAD_REQUEST, "bad_path"),
        Some(DomainError::Excluded(_) | DomainError::Missing(_)) => {
            (StatusCode::NOT_FOUND, "not_found")
        }
        Some(DomainError::Invalid(_)) => (StatusCode::BAD_REQUEST, "bad_request"),
        Some(
            DomainError::Conflict(_)
            | DomainError::WriteConflict(_)
            | DomainError::SourceChanged(_),
        ) => (StatusCode::CONFLICT, "conflict"),
        Some(DomainError::Binary | DomainError::Undecodable(_)) => {
            (StatusCode::UNSUPPORTED_MEDIA_TYPE, "bad_request")
        }
        Some(DomainError::Protected(_)) => (StatusCode::UNPROCESSABLE_ENTITY, "protected"),
        Some(DomainError::NoGit) => (StatusCode::NOT_IMPLEMENTED, "git_unavailable"),
        Some(DomainError::Unavailable(_)) => (StatusCode::SERVICE_UNAVAILABLE, "unavailable"),
        None => (StatusCode::INTERNAL_SERVER_ERROR, "internal"),
    };
    Fault(s, k, format!("{e:#}"))
}
pub(crate) fn json_response(status: StatusCode, v: &impl Serialize) -> Response {
    (
        status,
        [(header::CONTENT_TYPE, "application/json")],
        serde_json::to_vec(v).expect("serializable API value"),
    )
        .into_response()
}
pub(crate) fn ok(v: &impl Serialize) -> Response {
    json_response(StatusCode::OK, v)
}
