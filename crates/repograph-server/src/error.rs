use axum::{
    http::{StatusCode, header},
    response::{IntoResponse, Response},
};
use repograph_core::error::DomainError;
use serde::Serialize;
use serde_json::json;
#[derive(Debug)]
pub(crate) struct FaultInner(
    pub(crate) StatusCode,
    pub(crate) &'static str,
    pub(crate) String,
    Option<&'static str>,
);
pub(crate) type Fault = FaultInner;
#[allow(non_snake_case)]
pub(crate) fn Fault(status: StatusCode, code: &'static str, message: String) -> Fault {
    FaultInner(status, code, message, None)
}
impl std::fmt::Display for Fault {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.2)
    }
}
impl std::error::Error for Fault {}
impl IntoResponse for Fault {
    fn into_response(self) -> Response {
        let mut error = json!({"code": self.1, "message": self.2});
        if let Some(field) = self.3 {
            error["field"] = json!(field);
        }
        json_response(self.0, &json!({"error": error}))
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
    let field = match e.downcast_ref::<DomainError>() {
        Some(DomainError::InvalidField { field, .. }) => Some(*field),
        _ => None,
    };
    let (s, k) = match e.downcast_ref::<DomainError>() {
        Some(DomainError::BadPath(_)) => (StatusCode::BAD_REQUEST, "bad_path"),
        Some(DomainError::Excluded(_) | DomainError::Missing(_)) => {
            (StatusCode::NOT_FOUND, "not_found")
        }
        Some(DomainError::Invalid(_) | DomainError::InvalidField { .. }) => (StatusCode::BAD_REQUEST, "bad_request"),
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
        None => (StatusCode::INTERNAL_SERVER_ERROR, "internal"),
    };
    FaultInner(s, k, format!("{e:#}"), field)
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

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::to_bytes;

    #[tokio::test]
    async fn field_error_response_includes_field() {
        let response = classify(repograph_core::error::invalid_field("title", "Title is required")).into_response();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let body: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(body, json!({"error": {"code": "bad_request", "message": "Title is required", "field": "title"}}));

        let response = classify(repograph_core::error::invalid("Invalid input")).into_response();
        let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let body: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(body, json!({"error": {"code": "bad_request", "message": "Invalid input"}}));
    }
}
