use crate::{
    api::{FileKind, RefKind, TargetType},
    kinds::extension,
    paths::{normalize, normalize_pattern, parent, parents},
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
            repo.dirs.get_key_value(path)
                .filter(|_| repo.omitted.is_none() || !repo.settings.config.scan.excluded(path))
                .map(|(p, _)| (p.clone(), TargetType::Dir))
        })
}
pub(super) fn excluded_on_disk(repo: &Repo, path: &str) -> bool {
    repo.external_reference(path)
}
pub(super) fn scheme(raw: &str) -> bool {
    raw.split_once(':').is_some_and(|(s, _)| {
        s.as_bytes().first().is_some_and(u8::is_ascii_alphabetic)
            && s.bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"+.-".contains(&c))
    })
}
fn known(repo: &Repo, path: &str) -> bool {
    repo.settings.config.kind_override(path).unwrap_or_else(|| FileKind::of(path)) != FileKind::Other
        || repo
            .settings
            .config
            .references
            .extensions
            .iter()
            .any(|e| e.eq_ignore_ascii_case(extension(path)))
}
use crate::config::RefRoot;
use std::collections::HashSet;
pub(super) struct Roots<'a> {
    prefixes: Vec<(&'a RefRoot, HashSet<&'a str>)>,
    pub resolvers: Arc<super::declarative::Resolvers>,
}
impl<'a> Roots<'a> {
    pub fn new(repo: &'a Repo) -> Self {
        Self::build(repo, None, || true)
    }
    pub(super) fn build(repo: &'a Repo, previous: Option<(&[crate::config::Resolver], &super::declarative::Resolvers)>, active: impl Fn() -> bool) -> Self {
        Self {
            prefixes: repo.settings
                .config
                .references
                .roots
                .iter()
                .map(|r| {
                    let dirs = repo
                        .files
                        .iter()
                        .take_while(|_| active()).filter(|f| repo.visible(f))
                        .filter(|f| crate::paths::name(&f.path) == r.base.nearest_ancestor_with)
                        .map(|f| parent(&f.path))
                        .collect();
                    (r, dirs)
                })
                .collect(),
            resolvers: Arc::new(super::declarative::Resolvers::build(repo, previous, active)),
        }
    }
    pub fn for_source<'s>(&'s self, from: &'s str) -> Vec<(&'s RefRoot, Option<&'s str>)> {
        self.prefixes
            .iter()
            .map(|(r, dirs)| {
                let nearest = parents(from).find(|p| dirs.contains(p)).or_else(|| {
                    (r.base.fallback_single && dirs.len() == 1)
                        .then(|| *dirs.iter().next().unwrap())
                });
                (*r, nearest)
            })
            .collect()
    }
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
pub(super) fn clean(base: &str, p: &str) -> Option<String> {
    let s = join(base, p);
    match normalize(&s).ok()? {
        Cow::Borrowed(_) => Some(s),
        Cow::Owned(s) => Some(s),
    }
}
pub(super) fn clean_pattern(base: &str, pattern: &str) -> Option<String> {
    let joined = join(base, pattern);
    Some(match normalize_pattern(&joined).ok()? {
        Cow::Borrowed(_) => joined,
        Cow::Owned(pattern) => pattern,
    })
}
static TOKEN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:[\pL\pM\pN_./~@+*{}<>\-]|\$\{[^}\r\n]*\}|%[0-9]*[sd])+$").unwrap()
});
static PRINTF: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"%[0-9]*[sd]").unwrap());
pub(super) fn templated(raw: &str) -> bool {
    raw.contains(['<', '>', '{', '}', '*']) || PRINTF.is_match(raw)
}
pub(super) fn trim_punctuation(raw: &str) -> &str {
    raw.trim_end_matches([
        '.', ',', ';', ':', '!', '?', ')', ']', '\'', '"', '。', '，', '、', '；', '：', '！',
        '？', '）', '」', '』',
    ])
}
type Resolution = (Option<Arc<str>>, TargetType, Option<String>, bool);
const PROBE: [&str; 6] = ["ts", "tsx", "js", "jsx", "mjs", "json"];

pub(super) fn resolve(
    repo: &Repo,
    from: &Arc<str>,
    raw: &str,
    kind: &RefKind,
    bases: &[(&RefRoot, Option<&str>)],
) -> Option<Resolution> {
    let mention = *kind == RefKind::Mention;
    let base = raw.split(['?', '#']).next().unwrap();
    let decoded = percent_decode_str(base).decode_utf8_lossy();
    let mapping = bases
        .iter()
        .rev()
        .filter(|(r, _)| decoded.starts_with(&r.prefix))
        .max_by_key(|(r, _)| r.prefix.len());
    let mapped = mapping.is_some_and(|(r, _)| r.prefix != "/");
    let pattern = matches!(kind, RefKind::Pattern(_));
    let raw = if mention || pattern || mapped {
        trim_punctuation(raw)
    } else {
        raw
    };
    let decoded = &decoded[..decoded.len() - base.len().saturating_sub(raw.len())];
    if mapping.is_some_and(|(r, _)| scheme(&r.prefix))
        && mapping.is_some_and(|(r, _)| {
            decoded
                .strip_prefix(&r.prefix)
                .is_some_and(|p| p.chars().all(|c| matches!(c, '.' | '/' | '…')))
        })
    {
        return None;
    }
    let token = if mapping.is_some() && !raw.contains(['?', '#']) {
        decoded
    } else {
        raw
    };
    if mention
        && !mapped
        && (!TOKEN.is_match(token) || token.bytes().all(|b| b == b'/' || b == b'.'))
    {
        return None;
    }
    let anchor = || raw.split_once('#').map(|(_, a)| a.to_owned());
    if (!mapped && scheme(decoded)) || decoded.starts_with("//") {
        return (!mention).then(|| (None, TargetType::External, anchor(), false));
    }
    let unprefixed = mapping
        .and_then(|(r, _)| decoded.strip_prefix(&r.prefix))
        .unwrap_or(decoded);
    let marker = if mention || mapped || pattern {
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
        let directory = &prefix[..end];
        if directory.is_empty()
            || (mapping.is_some() || decoded.starts_with('/'))
                && clean("", directory.trim_start_matches('/')).is_none_or(|p| p.is_empty())
        {
            return None;
        }
        directory
    } else {
        unprefixed
    };
    if mention && !mapped && marker.is_none() && !decoded.contains('/') && !known(repo, path) {
        return None;
    }
    if path.is_empty() && !mapped && !decoded.starts_with('/') {
        return Some((Some(from.clone()), TargetType::File, anchor(), false));
    }
    let lookup = |candidate: &str| -> Option<Resolution> {
        if let Some((p, ty)) = existing(repo, candidate)
            && (marker.is_none() || ty == TargetType::Dir)
        {
            return Some((Some(p), ty, anchor(), false));
        }
        if excluded_on_disk(repo, candidate) {
            return Some((None, TargetType::External, anchor(), false));
        }
        None
    };
    let rooted = decoded.starts_with('/');
    let rel = if rooted {
        path.trim_start_matches('/')
    } else {
        path
    };
    if let Some((selected, _)) = mapping {
        let mut first_missing = None;
        let mut has_base = false;
        for (r, dir) in bases.iter().filter(|(r, _)| r.prefix == selected.prefix) {
            let Some(dir) = dir else {
                continue;
            };
            has_base = true;
            for probe in &r.probes {
                let base = if probe == "." {
                    Cow::Borrowed(*dir)
                } else {
                    Cow::Owned(join(dir, probe))
                };
                if let Some(p) = clean(&base, rel) {
                    if let Some(hit) = lookup(&p) {
                        return Some(hit);
                    }
                    if !rooted && first_missing.is_none() {
                        first_missing = Some(p);
                    }
                }
            }
        }
        if !rooted {
            let broken = first_missing
                .as_ref()
                .map_or(has_base, |p| !repo.excluded_reference(p));
            return Some((
                first_missing.map(Into::into),
                TargetType::Missing,
                anchor(),
                broken,
            ));
        }
    }
    let rel = if rooted && mapped {
        decoded[..decoded.len() - unprefixed.len() + path.len()].trim_start_matches('/')
    } else {
        rel
    };
    let base = if rooted { "" } else { parent(from) };
    let Some(mut candidate) = clean(base, rel) else {
        return Some((None, TargetType::Missing, anchor(), true));
    };
    let literal = lookup(&candidate);
    if *kind == RefKind::Import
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
    if mention && !rooted && !mapped {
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
    if mention && !mapped {
        let first = rel.split('/').next().unwrap_or("");
        if !(rel.ends_with('/') || known(repo, rel))
            || !(matches!(first, "." | "..")
                || !first.is_empty() && existing(repo, first).is_some())
        {
            return None;
        }
    }
    let broken = !repo.excluded_reference(&candidate);
    Some((
        Some(candidate.into()),
        TargetType::Missing,
        anchor(),
        broken,
    ))
}
