use crate::error::DomainError;
use std::borrow::Cow;

pub fn below(path: &str, prefix: &str) -> bool {
    prefix.is_empty()
        || path == prefix
        || path
            .strip_prefix(prefix)
            .is_some_and(|tail| tail.starts_with('/'))
}
pub fn parent(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(p, _)| p)
}
pub fn name(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or("")
}
pub fn parents(path: &str) -> impl Iterator<Item = &str> {
    std::iter::successors((!path.is_empty()).then(|| parent(path)), |p| {
        (!p.is_empty()).then(|| parent(p))
    })
}

pub fn normalize(path: &str) -> Result<Cow<'_, str>, DomainError> {
    let bytes = path.as_bytes();
    if path.starts_with('/')
        || path.contains(['\\', '\0'])
        || (bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && &bytes[1..3] == b":/")
    {
        return Err(DomainError::BadPath(path.into()));
    }
    if path.is_empty() || !path.split('/').any(|p| matches!(p, "" | "." | "..")) {
        return Ok(Cow::Borrowed(path));
    }
    let mut out = String::with_capacity(path.len());
    for part in path.split('/') {
        match part {
            "" | "." => (),
            ".." if !out.is_empty() => out.truncate(parent(&out).len()),
            ".." => return Err(DomainError::BadPath(path.into())),
            _ => {
                if !out.is_empty() {
                    out.push('/');
                }
                out.push_str(part);
            }
        }
    }
    Ok(Cow::Owned(out))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn normalize_and_reject_traversal() {
        assert_eq!(normalize("docs//tmp/.././art/").unwrap(), "docs/art");
        assert_eq!(normalize("x/..").unwrap(), "");
        for p in ["/etc/passwd", "../a", "x/../../a", "a\\b", "a\0b", "C:/x"] {
            assert!(normalize(p).is_err(), "{p:?}");
        }
        assert!(!below("docs/artful", "docs/art"));
    }
}
