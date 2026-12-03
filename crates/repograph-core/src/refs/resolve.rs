use crate::{
    api::{FileKind, RefKind, TargetType},
    kinds::extension,
    paths::{normalize, parent, parents},
    scan::Repo,
};
use percent_encoding::percent_decode_str;
use regex::Regex;
use std::{
    borrow::Cow,
    sync::{Arc, LazyLock},
};

pub(super) fn existing(repo: &Repo, path: &str) -> Option<(Arc<str>, TargetType)> {
    repo.file(path)
        .map(|f| (f.path.clone(), TargetType::File))
        .or_else(|| {
            repo.dirs
                .get_key_value(path)
                .map(|(p, _)| (p.clone(), TargetType::Dir))
        })
}
pub(super) fn scheme(raw: &str) -> bool {
    raw.split_once(':').is_some_and(|(s, _)| {
        s.as_bytes().first().is_some_and(u8::is_ascii_alphabetic)
            && s.bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"+.-".contains(&c))
    })
}
fn known(repo: &Repo, path: &str) -> bool {
    FileKind::of(path) != FileKind::Other
        || repo
            .settings
            .config
            .references
            .extensions
            .iter()
            .any(|e| e.eq_ignore_ascii_case(extension(path)))
}
pub(super) fn nearest_project<'a>(repo: &Repo, from: &'a str, marker: &str) -> Option<&'a str> {
    parents(from).find(|p| repo.file(&join(p, marker)).is_some())
}
fn join(base: &str, p: &str) -> String {
    if base.is_empty() {
        p.into()
    } else if p.is_empty() {
        base.into()
    } else {
        format!("{base}/{p}")
    }
}
fn clean(base: &str, p: &str) -> Option<String> {
    let s = join(base, p);
    match normalize(&s).ok()? {
        Cow::Borrowed(_) => Some(s),
        Cow::Owned(s) => Some(s),
    }
}
static TOKEN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:[\pL\pM\pN_./~@+*{}<>\-]|\$\{[^}\r\n]*\}|%[0-9]*[sd])+$").unwrap()
});
static PRINTF: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"%[0-9]*[sd]").unwrap());
type Resolution = (Option<Arc<str>>, TargetType, Option<String>, bool);
const PROBE: [&str; 6] = ["ts", "tsx", "js", "jsx", "mjs", "json"];

pub(super) fn resolve(
    repo: &Repo,
    from: &Arc<str>,
    raw: &str,
    kind: RefKind,
    package: Option<&str>,
    godot_project: Option<&str>,
) -> Option<Resolution> {
    let mention = kind == RefKind::Mention;
    let godot = raw.starts_with("res://");
    let raw = if mention || godot {
        raw.trim_end_matches([
            '.', ',', ';', ':', '!', '?', ')', ']', '\'', '"', '。', '，', '、', '；', '：', '！',
            '？', '）', '」', '』',
        ])
    } else {
        raw
    };
    if godot
        && (raw == "res://"
            || raw
                .strip_prefix("res://")
                .is_some_and(|p| p.is_empty() || p.chars().all(|c| matches!(c, '.' | '/' | '…'))))
    {
        return None;
    }
    if mention && !godot && (!TOKEN.is_match(raw) || raw.bytes().all(|b| b == b'/' || b == b'.')) {
        return None;
    }
    let (base, anchor) = raw
        .split_once('#')
        .map_or((raw, None), |(s, a)| (s, Some(a)));
    let anchor = || anchor.map(str::to_owned);
    let base = base.split_once('?').map_or(base, |(s, _)| s);
    let decoded = percent_decode_str(base).decode_utf8_lossy();
    if !godot && (scheme(&decoded) || decoded.starts_with("//")) {
        return (!mention).then(|| (None, TargetType::External, anchor(), false));
    }
    let unprefixed = decoded.strip_prefix("res://").unwrap_or(&decoded);
    let marker = if mention || godot {
        [
            unprefixed.find(['<', '>', '{', '}', '*']),
            PRINTF.find(unprefixed).map(|m| m.start()),
        ]
        .into_iter()
        .flatten()
        .min()
    } else {
        None
    };
    let path = if let Some(m) = marker {
        let prefix = &unprefixed[..m];
        let end = prefix.rfind('/').map_or(0, |x| x + 1);
        if end == 0 && !godot {
            return None;
        }
        &prefix[..end]
    } else {
        unprefixed
    };
    if mention && !godot && marker.is_none() && !path.contains('/') && !known(repo, path) {
        return None;
    }
    if path.is_empty() && !godot {
        return Some((Some(from.clone()), TargetType::File, anchor(), false));
    }
    let lookup = |candidate: &str| -> Option<Resolution> {
        if let Some((p, ty)) = existing(repo, candidate)
            && (marker.is_none() || ty == TargetType::Dir)
        {
            return Some((Some(p), ty, anchor(), false));
        }
        if repo.settings.config.scan.excluded(candidate)
            && repo
                .root
                .join(candidate)
                .canonicalize()
                .is_ok_and(|p| p.starts_with(&repo.root))
        {
            return Some((None, TargetType::External, anchor(), false));
        }
        None
    };
    let rooted = !godot && path.starts_with('/');
    let rel = if rooted { &path[1..] } else { path };
    let base = if godot {
        match godot_project {
            Some(p) => p,
            None => return Some((None, TargetType::Missing, anchor(), false)),
        }
    } else if rooted {
        ""
    } else {
        parent(from)
    };
    let Some(mut candidate) = clean(base, rel) else {
        return Some((None, TargetType::Missing, anchor(), true));
    };
    if rooted && let Some(pkg) = package {
        for base in [join(pkg, "public"), pkg.to_owned()] {
            if let Some(result) = lookup(&join(&base, &candidate)) {
                return Some(result);
            }
        }
    }
    let literal = lookup(&candidate);
    if kind == RefKind::Import
        && literal
            .as_ref()
            .is_none_or(|(_, t, _, _)| *t == TargetType::Dir)
    {
        let mut probe = candidate.clone();
        for sep in [".", "/index."] {
            probe.push_str(sep);
            let n = probe.len();
            for e in PROBE {
                probe.push_str(e);
                if let Some(found) = lookup(&probe) {
                    return Some(found);
                }
                probe.truncate(n);
            }
            probe.truncate(candidate.len());
        }
    }
    if literal.is_some() {
        return literal;
    }
    if mention && !rooted && !godot {
        for p in parents(base) {
            if let Some(alt) = clean(p, rel) {
                if let Some(found) = lookup(&alt) {
                    return Some(found);
                }
                if p.is_empty() && !rel.starts_with("./") && !rel.starts_with("../") {
                    candidate = alt;
                }
            }
        }
    }
    if mention && !godot {
        let first = rel.split('/').next().unwrap_or("");
        if !(rel.ends_with('/') || known(repo, rel))
            || !(matches!(first, "." | "..")
                || !first.is_empty() && existing(repo, first).is_some())
        {
            return None;
        }
    }
    let broken = !repo.settings.config.scan.excluded(&candidate);
    Some((
        Some(candidate.into()),
        TargetType::Missing,
        anchor(),
        broken,
    ))
}
