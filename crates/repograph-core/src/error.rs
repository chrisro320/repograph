#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DomainError {
    BadPath(String),
    Excluded(String),
    Invalid(String),
    Missing(String),
    Conflict(String),
    WriteConflict(String),
    SourceChanged(String),
    Binary,
    Undecodable(String),
    NoGit,
    Unavailable(String),
    Protected(Vec<crate::api::ProtectReason>),
}
impl std::fmt::Display for DomainError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::BadPath(p) => write!(f, "unsafe repository path: {p:?}"),
            Self::Excluded(p) => write!(f, "excluded repository path: {p:?}"),
            Self::Invalid(s) | Self::Missing(s) | Self::WriteConflict(s) | Self::Unavailable(s) => {
                f.write_str(s)
            }
            Self::Conflict(rev) => write!(f, "catalog revision conflict; current revision: {rev}"),
            Self::SourceChanged(p) => write!(f, "{p} changed during the read; retry"),
            Self::Undecodable(reason) => write!(f, "cannot decode media: {reason}"),
            Self::Binary => f.write_str("binary file has no text preview"),
            Self::Protected(reasons) => {
                f.write_str("受保護資產：")?;
                for (n, r) in reasons.iter().enumerate() {
                    if n > 0 {
                        f.write_str(", ")?;
                    }
                    write!(f, "{r}")?;
                }
                Ok(())
            }
            Self::NoGit => f.write_str("the served directory is not a Git worktree root"),
        }
    }
}
impl std::error::Error for DomainError {}
pub fn invalid(s: impl Into<String>) -> anyhow::Error {
    DomainError::Invalid(s.into()).into()
}
pub fn missing(s: impl Into<String>) -> anyhow::Error {
    DomainError::Missing(s.into()).into()
}
pub fn conflict(s: impl Into<String>) -> anyhow::Error {
    DomainError::WriteConflict(s.into()).into()
}
pub fn unavailable(s: impl Into<String>) -> anyhow::Error {
    DomainError::Unavailable(s.into()).into()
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
