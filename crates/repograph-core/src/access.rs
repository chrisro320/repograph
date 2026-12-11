use crate::{config::ScanRules, error::DomainError, paths::{normalize, repo_key}, platform_fs::{OFlags, open_beneath, open_dir}};
use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
};
pub fn open(root: &Path, rules: &ScanRules, input: &str) -> anyhow::Result<fs::File> {
    #[cfg(not(target_os = "linux"))]
    let root = root.canonicalize()?;
    #[cfg(not(target_os = "linux"))]
    let root = root.as_path();
    let canonical = checked_from_root(root, rules, input)?;
    let rel = canonical.strip_prefix(root)?;
    if rel.as_os_str().is_empty() {
        return Err(crate::error::missing(crate::tr!("access.not_file")));
    }
    let dir = open_dir(root)?;
    let file = open_beneath(&dir, rel, OFlags::empty()).map_err(|e| match e.kind() {
        ErrorKind::NotFound | ErrorKind::NotADirectory => crate::error::missing(input),
        #[cfg(unix)]
        _ if matches!(rustix::io::Errno::from_io_error(&e), Some(rustix::io::Errno::LOOP | rustix::io::Errno::XDEV)) => DomainError::BadPath(input.into()).into(),
        #[cfg(windows)]
        _ if e.raw_os_error() == Some(windows_sys::Win32::Foundation::ERROR_CANT_ACCESS_FILE as i32) => DomainError::BadPath(input.into()).into(),
        _ => e.into(),
    })?;
    if !file.metadata()?.is_file() {
        return Err(crate::error::missing(crate::tr!("access.not_file")));
    }
    Ok(file)
}
pub fn checked(root: &Path, rules: &ScanRules, input: &str) -> anyhow::Result<PathBuf> {
    #[cfg(not(target_os = "linux"))]
    let root = root.canonicalize()?;
    #[cfg(not(target_os = "linux"))]
    let root = root.as_path();
    checked_from_root(root, rules, input)
}

fn checked_from_root(root: &Path, rules: &ScanRules, input: &str) -> anyhow::Result<PathBuf> {
    let rel = normalize(input)?;
    if rules.excluded(&rel) {
        return Err(DomainError::Excluded(input.into()).into());
    }
    let joined = root.join(&*rel);
    let mut existing = joined.as_path();
    let canonical = loop {
        match fs::canonicalize(existing) {
            Ok(p) => break p,
            Err(e)
                if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory)
                    && existing != root =>
            {
                if fs::symlink_metadata(existing).is_ok_and(|m| m.is_symlink()) {
                    return Err(DomainError::BadPath(input.into()).into());
                }
                existing = existing
                    .parent()
                    .ok_or_else(|| DomainError::BadPath(input.into()))?;
            }
            Err(e) => return Err(e.into()),
        }
    };
    let tail = canonical
        .strip_prefix(root)
        .map_err(|_| DomainError::BadPath(input.into()))?;
    let suffix = joined
        .strip_prefix(existing)
        .expect("ancestor of joined path");
    if suffix.as_os_str().is_empty() {
        if rules.excluded(&repo_key(tail).ok_or_else(|| DomainError::BadPath(input.into()))?) {
            return Err(DomainError::Excluded(input.into()).into());
        }
        Ok(canonical)
    } else {
        let result = canonical.join(suffix);
        let rel = result.strip_prefix(root).expect("canonical ancestor inside root");
        if rules.excluded(&repo_key(rel).ok_or_else(|| DomainError::BadPath(input.into()))?) {
            return Err(DomainError::Excluded(input.into()).into());
        }
        Ok(result)
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    #[test]
    fn missing_children_and_symlinks_cannot_escape() {
        let repo = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let rules = ScanRules::default();
        std::os::unix::fs::symlink(outside.path(), repo.path().join("out")).unwrap();
        assert!(matches!(
            checked(repo.path(), &rules, "out/not-yet/file")
                .unwrap_err()
                .downcast_ref::<DomainError>(),
            Some(DomainError::BadPath(_))
        ));
        fs::create_dir(repo.path().join(".git")).unwrap();
        std::os::unix::fs::symlink(".git", repo.path().join("alias")).unwrap();
        assert!(matches!(
            checked(repo.path(), &rules, "alias/config")
                .unwrap_err()
                .downcast_ref::<DomainError>(),
            Some(DomainError::Excluded(_))
        ));
        assert!(checked(repo.path(), &rules, "new/future.png").is_ok());
        fs::create_dir(repo.path().join("private")).unwrap();
        std::os::unix::fs::symlink("private", repo.path().join("p")).unwrap();
        let rules = ScanRules {
            exclude: vec!["private/upcoming".into()],
            ..rules
        };
        assert!(matches!(
            checked(repo.path(), &rules, "p/upcoming/plan.png")
                .unwrap_err()
                .downcast_ref::<DomainError>(),
            Some(DomainError::Excluded(_))
        ));
    }
}
