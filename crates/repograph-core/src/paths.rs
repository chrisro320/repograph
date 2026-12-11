use crate::error::DomainError;
use std::{borrow::Cow, path::{Component, Path}};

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

pub fn repo_key(path: &Path) -> Option<String> {
    let mut key = String::new();
    for part in path.components() {
        let Component::Normal(name) = part else { return None };
        let name = name.to_str()?;
        if name.contains('\\') { return None; }
        if !key.is_empty() { key.push('/'); }
        key.push_str(name);
    }
    Some(key)
}

pub fn relative_path<'a>(path: &'a Path, base: &Path) -> Option<&'a Path> {
    #[cfg(not(any(windows, target_os = "macos")))]
    { path.strip_prefix(base).ok() }
    #[cfg(target_os = "macos")]
    { path.strip_prefix(base).ok().or_else(|| apple_relative_path(path, base)) }
    #[cfg(windows)]
    {
        use std::path::Prefix;
        fn eq(a: &std::ffi::OsStr, b: &std::ffi::OsStr) -> bool {
            if a == b { return true; }
            a.to_str().zip(b.to_str()).is_some_and(|(a, b)| a.to_uppercase() == b.to_uppercase())
        }
        let mut parts = path.components();
        for wanted in base.components() {
            let matched = match (parts.next()?, wanted) {
                (Component::Prefix(a), Component::Prefix(b)) => match (a.kind(), b.kind()) {
                    (Prefix::Disk(a) | Prefix::VerbatimDisk(a), Prefix::Disk(b) | Prefix::VerbatimDisk(b)) => a.eq_ignore_ascii_case(&b),
                    (Prefix::UNC(a, x) | Prefix::VerbatimUNC(a, x), Prefix::UNC(b, y) | Prefix::VerbatimUNC(b, y)) => eq(a, b) && eq(x, y),
                    _ => a == b,
                },
                (Component::Normal(a), Component::Normal(b)) => eq(a, b),
                (a, b) => a == b,
            };
            if !matched { return None; }
        }
        Some(parts.as_path())
    }
}

#[cfg(any(target_os = "macos", test))]
fn apple_relative_path<'a>(path: &'a Path, base: &Path) -> Option<&'a Path> {
    fn system_path(path: &Path) -> Option<&Path> {
        let relative = path.strip_prefix("/").ok()?;
        let private = relative.strip_prefix("private").ok();
        Some(private.filter(|p| p.starts_with("var") || p.starts_with("tmp")).unwrap_or(relative))
    }
    system_path(path)?.strip_prefix(system_path(base)?).ok()
}

pub fn same_path(a: &Path, b: &Path) -> bool {
    relative_path(a, b).is_some_and(|tail| tail.as_os_str().is_empty())
}

pub(crate) fn collision_key(path: &str) -> Cow<'_, str> {
    if cfg!(any(windows, target_os = "macos")) { Cow::Owned(path.to_lowercase()) }
    else { Cow::Borrowed(path) }
}

pub(crate) fn windows_component_valid(name: &str) -> bool {
    if name.contains([':', '<', '>', '"', '|', '?', '*']) || name.ends_with(['.', ' ']) || name.chars().any(char::is_control) { return false; }
    let stem = name.split('.').next().unwrap_or("").trim_end_matches(' ').to_ascii_uppercase();
    !matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$")
        && !["COM", "LPT"].iter().any(|prefix| stem.strip_prefix(prefix).is_some_and(|s| matches!(s, "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³")))
}

pub fn normalize(path: &str) -> Result<Cow<'_, str>, DomainError> {
    if cfg!(windows) && path.split('/').filter(|s| !matches!(*s, "" | "." | "..")).any(|name| !windows_component_valid(name)) {
        return Err(DomainError::BadPath(path.into()));
    }
    normalize_pattern(path)
}

pub(crate) fn normalize_pattern(path: &str) -> Result<Cow<'_, str>, DomainError> {
    let bytes = path.as_bytes();
    if path.starts_with('/')
        || path.contains(['\\', '\0'])
        || (bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
            && (cfg!(windows) || bytes.get(2) == Some(&b'/')))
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
#[test]
fn normalizes_globs_without_treating_them_as_disk_paths() {
    assert_eq!(normalize_pattern("./**/Cargo.toml").unwrap(), "**/Cargo.toml");
    assert_eq!(normalize_pattern("src/?[ab].rs").unwrap(), "src/?[ab].rs");
    assert!(normalize_pattern("../*.md").is_err());
    assert!(normalize_pattern("C:/*.md").is_err());
    #[cfg(windows)]
    assert!(normalize("**/Cargo.toml").is_err());
}

#[cfg(test)]
#[test]
fn matches_macos_system_directory_aliases_without_disk_access() {
    let path = Path::new("/var/folders/repo/nested/removed.log");
    let base = Path::new("/private/var/folders/repo");
    assert_eq!(apple_relative_path(path, base), Some(Path::new("nested/removed.log")));
    assert_eq!(apple_relative_path(Path::new("/private/tmp/repo"), Path::new("/tmp/repo")), Some(Path::new("")));
    assert!(apple_relative_path(Path::new("/private/elsewhere"), Path::new("/elsewhere")).is_none());
    assert!(apple_relative_path(path, Path::new("var/folders/repo")).is_none());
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
    #[test]
    fn disk_keys_and_windows_components() {
        assert_eq!(repo_key(&Path::new("one").join("two")).as_deref(), Some("one/two"));
        assert_eq!(repo_key(Path::new("one/../two")), None);
        for bad in ["C:", "side:stream", "report. ", "NUL.txt", "lPt².log", "CON .xml"] {
            assert!(!windows_component_valid(bad), "{bad}");
        }
        assert!(windows_component_valid("COM10.txt"));
    }

    #[cfg(windows)]
    #[test]
    fn notify_paths_compare_across_unc_and_drive_prefix_forms() {
        let p = Path::new(r"\\?\UNC\SERVER\Share\Project\Docs\README.md");
        let base = Path::new(r"\\server\share\project");
        assert_eq!(relative_path(p, base).and_then(repo_key).as_deref(), Some("Docs/README.md"));
        assert!(same_path(Path::new(r"\\?\C:\Project"), Path::new(r"c:\project")));
        assert!(!same_path(Path::new(r"C:\Project"), Path::new(r"D:\Project")));
        assert!(relative_path(p, Path::new(r"\\server\share\projection")).is_none());
    }
}
