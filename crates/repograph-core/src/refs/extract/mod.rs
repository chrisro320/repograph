mod css;
mod html;
mod imports;
mod markdown;
mod mention;
pub(crate) use markdown::inline_link;
use super::resolve::{Roots, resolve};
use crate::{
    api::{Ref, RefKind},
    kinds::extension,
    scan::Repo,
};
use regex::Regex;
use std::{
    ops::Range,
    sync::{Arc, LazyLock},
};
struct Hit {
    span: Range<usize>,
    kind: RefKind,
    decoded: Option<String>,
}
fn re(pattern: &str) -> Regex {
    Regex::new(pattern).expect("static reference regex")
}
fn capture_hits(text: &str, offset: usize, regex: &Regex, kind: RefKind, hits: &mut Vec<Hit>) {
    for cap in regex.captures_iter(text) {
        if let Some(m) = if cap.len() == 1 {
            cap.get(0)
        } else {
            cap.iter().skip(1).flatten().next()
        } {
            hits.push(Hit {
                span: offset + m.start()..offset + m.end(),
                kind: kind.clone(),
                decoded: None,
            });
        }
    }
}

fn merge(mut ranges: Vec<Range<usize>>) -> Vec<Range<usize>> {
    ranges.sort_unstable_by_key(|r| r.start);
    let mut merged: Vec<Range<usize>> = Vec::with_capacity(ranges.len());
    for r in ranges {
        if let Some(last) = merged.last_mut()
            && last.end >= r.start
        {
            last.end = last.end.max(r.end);
        } else {
            merged.push(r);
        }
    }
    merged
}
fn covered(ranges: &[Range<usize>], p: usize) -> bool {
    ranges
        .get(ranges.partition_point(|r| r.end <= p))
        .is_some_and(|r| r.start <= p)
}
pub(super) struct Candidate {
    start: usize,
    line: usize,
    col: usize,
    kind: RefKind,
    raw: Box<str>,
    decoded: Option<String>,
}

pub(super) fn extract(repo: &Repo, from: &Arc<str>, text: &str, builtin: bool, roots: &Roots<'_>) -> Vec<Ref> {
    resolve_all(repo, from, &candidates(repo, from, text, builtin), roots)
}

pub(super) fn candidates(
    repo: &Repo,
    from: &str,
    text: &str,
    builtin: bool,
) -> Vec<Candidate> {
    let ext = extension(from).to_ascii_lowercase();
    let mut hits = Vec::new();
    let mut fences = Vec::new();
    let mut masks = Vec::new();
    let md = builtin && matches!(ext.as_str(), "md" | "markdown");
    if md {
        markdown::collect(text, &mut hits, &mut masks, &mut fences);
    }
    if md || builtin && matches!(ext.as_str(), "html" | "tsx" | "jsx") {
        html::collect(text, &mut hits);
        css::collect(text, true, &mut hits);
        imports::collect(text, true, &mut hits);
    }
    if builtin && matches!(ext.as_str(), "css" | "scss") {
        css::collect(text, false, &mut hits);
    }
    if builtin
        && matches!(
            ext.as_str(),
            "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" | "mts"
        )
    {
        imports::collect(text, false, &mut hits);
    }
    let explicit = if repo.settings.config.references.patterns.is_empty() {
        Vec::new()
    } else {
        merge(hits.iter().map(|h| h.span.clone()).collect())
    };
    for pattern in &repo.settings.config.references.patterns {
        if pattern.scans(&ext, builtin) {
            for captures in pattern.regex.0.captures_iter(text) {
                let token = if captures.len() == 1 {
                    captures.get(0)
                } else {
                    captures.iter().skip(1).flatten().next()
                };
                if let Some(m) = token
                    && !m.is_empty()
                    && explicit
                        .get(explicit.partition_point(|e| e.end <= m.start()))
                        .is_none_or(|e| e.start >= m.end())
                {
                    hits.push(Hit {
                        span: m.range(),
                        kind: RefKind::Pattern(pattern.id.clone()),
                        decoded: None,
                    });
                }
            }
        }
    }
    if builtin {
        mention::templates(text, &mut hits, &mut masks);
    }
    let fences = merge(fences);
    hits.retain(|h| !covered(&fences, h.span.start));
    masks.extend(fences);
    masks.extend(hits.iter().map(|h| h.span.clone()));
    if builtin {
        mention::collect(text, &mut hits, masks);
    }
    hits.sort_by_key(|h| h.span.start);
    let mut cursor = 0;
    let mut line = 1;
    let mut col = 1;
    hits.into_iter().map(|h| {
        let raw = &text[h.span.clone()];
        let kind = if raw.contains("${") {
            RefKind::Mention
        } else {
            h.kind
        };
        let advance = &text[cursor..h.span.start];
        if let Some(last) = advance.rfind('\n') {
            line += advance.bytes().filter(|&b| b == b'\n').count();
            col = 1 + advance[last + 1..].encode_utf16().count();
        } else {
            col += advance.encode_utf16().count();
        }
        cursor = h.span.start;
        Candidate { start: cursor, line, col, kind, raw: raw.into(), decoded: h.decoded }
    }).collect()
}

pub(super) fn resolve_all(repo: &Repo, from: &Arc<str>, candidates: &[Candidate], roots: &Roots<'_>) -> Vec<Ref> {
    let bases = roots.for_source(from);
    let mut previous_end = 0;
    let mut out = Vec::new();
    for hit in candidates {
        if hit.start < previous_end { continue; }
        let token = hit.decoded.as_deref().unwrap_or(&hit.raw);
        let Some((target, target_type, anchor, broken)) = roots.resolvers.target(repo, from, token, &hit.kind)
            .map(|p| (Some(p), crate::api::TargetType::File, None, false))
            .or_else(|| resolve(repo, from, token, &hit.kind, &bases)) else { continue };
        previous_end = hit.start + hit.raw.len();
        out.push(Ref {
            from: from.clone(),
            line: hit.line,
            col: hit.col,
            raw: hit.raw.to_string(),
            kind: hit.kind.clone(),
            target,
            anchor,
            target_type,
            broken,
            origin: None,
            strength: None,
        });
    }
    out
}
