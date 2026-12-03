use crate::{config::ScanRules, error::DomainError, paths::normalize};
use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
};
/// Open the validated canonical path beneath a pinned root; a concurrently replaced symlink cannot redirect the descriptor.
pub fn open(root: &Path, rules: &ScanRules, input: &str) -> anyhow::Result<fs::File> {
    use rustix::fs::{Mode, OFlags, ResolveFlags, openat2};
    let canonical = checked(root, rules, input)?;
    let rel = canonical.strip_prefix(root)?;
    if rel.as_os_str().is_empty() {
        return Err(crate::error::missing("not a regular file"));
    }
    let dir = fs::File::open(root)?;
    let fd = openat2(
        &dir,
        rel,
        OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NONBLOCK,
        Mode::empty(),
        ResolveFlags::BENEATH | ResolveFlags::NO_SYMLINKS,
    )
    .map_err(|e| match e {
        rustix::io::Errno::LOOP | rustix::io::Errno::XDEV => {
            anyhow::Error::from(DomainError::BadPath(input.into()))
        }
        rustix::io::Errno::NOENT | rustix::io::Errno::NOTDIR => crate::error::missing(input),
        e => std::io::Error::from(e).into(),
    })?;
    let file = fs::File::from(fd);
    if !file.metadata()?.is_file() {
        return Err(crate::error::missing("not a regular file"));
    }
    Ok(file)
}
/// Also checks missing destinations (e.g. planned assets): their nearest existing
/// ancestor must resolve inside the repository. A dangling symlink is not a new path.
/// Callers use the returned path, never the original unchecked spelling, for I/O.
pub fn checked(root: &Path, rules: &ScanRules, input: &str) -> anyhow::Result<PathBuf> {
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
        if rules.excluded(&tail.to_string_lossy()) {
            return Err(DomainError::Excluded(input.into()).into());
        }
        Ok(canonical)
    } else {
        let result = canonical.join(suffix);
        if rules.excluded(
            &result
                .strip_prefix(root)
                .expect("canonical ancestor inside root")
                .to_string_lossy(),
        ) {
            return Err(DomainError::Excluded(input.into()).into());
        }
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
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
