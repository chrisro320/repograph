#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DomainError {
    BadPath(String),
    Excluded(String),
    Invalid(String),
    InvalidField { field: &'static str, message: String },
    Missing(String),
    Conflict(String),
    WriteConflict(String),
    SourceChanged(String),
    Binary,
    Undecodable(String),
    NoGit,
    Protected(Vec<crate::api::ProtectReason>),
}
impl std::fmt::Display for DomainError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::BadPath(p) => f.write_str(&crate::tr!("error.bad_path", path = format!("{p:?}"))),
            Self::Excluded(p) => f.write_str(&crate::tr!("error.excluded", path = format!("{p:?}"))),
            Self::Invalid(s) | Self::Missing(s) | Self::WriteConflict(s) => f.write_str(s),
            Self::InvalidField { message, .. } => f.write_str(message),
            Self::Conflict(rev) => f.write_str(&crate::tr!("error.conflict", revision = rev)),
            Self::SourceChanged(p) => f.write_str(&crate::tr!("error.source_changed", path = p)),
            Self::Undecodable(reason) => f.write_str(&crate::tr!("error.undecodable", reason = reason)),
            Self::Binary => f.write_str(&crate::tr!("error.binary")),
            Self::Protected(reasons) => {
                let reasons = reasons.iter().map(ToString::to_string).collect::<Vec<_>>().join(", ");
                f.write_str(&crate::tr!("error.protected", reasons = reasons))
            }
            Self::NoGit => f.write_str(&crate::tr!("error.no_git")),
        }
    }
}
impl std::error::Error for DomainError {}
pub fn invalid(s: impl Into<String>) -> anyhow::Error {
    DomainError::Invalid(s.into()).into()
}
pub fn invalid_field(field: &'static str, message: impl Into<String>) -> anyhow::Error {
    DomainError::InvalidField { field, message: message.into() }.into()
}
pub fn missing(s: impl Into<String>) -> anyhow::Error {
    DomainError::Missing(s.into()).into()
}
pub fn conflict(s: impl Into<String>) -> anyhow::Error {
    DomainError::WriteConflict(s.into()).into()
}
pub(crate) fn vanished(e: &anyhow::Error) -> bool {
    matches!(
        e.downcast_ref::<DomainError>(),
        Some(DomainError::Missing(_))
    ) || e.downcast_ref::<std::io::Error>().is_some_and(|e| {
        matches!(
            e.kind(),
            std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
        )
    })
}
