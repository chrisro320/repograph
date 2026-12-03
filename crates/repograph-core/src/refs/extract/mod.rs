mod css;
mod godot;
mod html;
mod imports;
mod markdown;
mod mention;
use super::resolve::{nearest_project, resolve};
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
        if let Some(m) = cap.iter().skip(1).flatten().next() {
            hits.push(Hit {
                span: offset + m.start()..offset + m.end(),
                kind,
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
pub(super) fn extract(
    repo: &Repo,
    from: &Arc<str>,
    text: &str,
    sole_project: Option<&str>,
) -> Vec<Ref> {
    let ext = extension(from).to_ascii_lowercase();
    let mut hits = Vec::new();
    let mut fences = Vec::new();
    let mut masks = Vec::new();
    let md = matches!(ext.as_str(), "md" | "markdown");
    if md {
        markdown::collect(text, &mut hits, &mut masks, &mut fences);
    }
    if md || matches!(ext.as_str(), "html" | "tsx" | "jsx") {
        html::collect(text, &mut hits);
        css::collect(text, true, &mut hits);
        imports::collect(text, true, &mut hits);
    }
    if matches!(ext.as_str(), "css" | "scss") {
        css::collect(text, false, &mut hits);
    }
    if matches!(
        ext.as_str(),
        "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" | "mts"
    ) {
        imports::collect(text, false, &mut hits);
    }
    godot::collect(text, &mut hits);
    mention::templates(text, &mut hits, &mut masks);
    let fences = merge(fences);
    hits.retain(|h| !covered(&fences, h.span.start));
    masks.extend(fences);
    masks.extend(hits.iter().map(|h| h.span.clone()));
    mention::collect(text, &mut hits, masks);
    hits.sort_by_key(|h| h.span.start);
    let package = nearest_project(repo, from, "package.json");
    let godot_project = nearest_project(repo, from, "project.godot").or(sole_project);
    let mut out = Vec::new();
    let mut cursor = 0;
    let mut line = 1;
    let mut col = 1;
    let mut previous_end = 0;
    for h in hits {
        if h.span.start < previous_end {
            continue;
        }
        let raw = &text[h.span.clone()];
        let kind = if raw.contains("${") {
            RefKind::Mention
        } else {
            h.kind
        };
        let Some((target, target_type, anchor, broken)) = resolve(
            repo,
            from,
            h.decoded.as_deref().unwrap_or(raw),
            kind,
            package,
            godot_project,
        ) else {
            continue;
        };
        previous_end = h.span.end;
        let advance = &text[cursor..h.span.start];
        if let Some(last) = advance.rfind('\n') {
            line += advance.bytes().filter(|&b| b == b'\n').count();
            col = 1 + advance[last + 1..].encode_utf16().count();
        } else {
            col += advance.encode_utf16().count();
        }
        cursor = h.span.start;
        out.push(Ref {
            from: from.clone(),
            line,
            col,
            raw: raw.into(),
            kind,
            target,
            anchor,
            target_type,
            broken,
        });
    }
    out
}
