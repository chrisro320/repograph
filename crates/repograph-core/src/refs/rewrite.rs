use super::{extract::{extract, inline_link}, resolve::{Roots, clean, existing, resolve, templated, trim_punctuation}};
use crate::{api::{Ref, RefKind}, error::{conflict, invalid}, kinds::extension, paths::{below, parent}, scan::{CONTENT_LIMIT, Repo}};
use anyhow::{Result, ensure};
use std::ops::Range;
use percent_encoding::{AsciiSet, CONTROLS, percent_decode_str, utf8_percent_encode};

fn encode(path: &str, next: &str) -> String {
    const ESCAPE: &AsciiSet = &CONTROLS.add(b' ').add(b'"').add(b'\'').add(b'(').add(b')').add(b'<').add(b'>')
        .add(b'#').add(b'?').add(b'%').add(b'`').add(b'\\').add(b'&').add(b'$').add(b'{').add(b'}');
    let mut encoded = String::new();
    for c in next.chars() {
        if c.is_ascii() || path.contains('%') { encoded.extend(utf8_percent_encode(c.encode_utf8(&mut [0;4]), ESCAPE)); }
        else { encoded.push(c); }
    }
    encoded
}

pub(crate) fn rewrite_style(from: &str, raw: &str, target: &str) -> String {
    let (path, suffix) = raw.split_at(raw.find(['?', '#']).unwrap_or(raw.len()));
    let mut next = String::new();
    if path.starts_with('/') { next.push('/'); next.push_str(target); }
    else {
        let mut dirs = parent(from).split('/').filter(|s| !s.is_empty()).peekable();
        let mut parts = target.split('/').peekable();
        while dirs.peek().is_some() && dirs.peek() == parts.peek() { dirs.next(); parts.next(); }
        let up = dirs.count();
        if up == 0 && path.starts_with("./") { next.push_str("./"); }
        for _ in 0..up { next.push_str("../"); }
        for p in parts { if !next.is_empty() && !next.ends_with('/') { next.push('/'); } next.push_str(p); }
        if next.is_empty() { next.push('.'); }
    }
    if path.ends_with('/') && !next.ends_with('/') { next.push('/'); }
    encode(path, &next) + suffix
}

fn unsupported(r: &Ref) -> anyhow::Error {
    invalid(crate::tr!("repair.unresolved", path = r.from, line = r.line))
}

#[derive(Clone, Copy)]
pub(crate) enum Edit<'a> { Broken(&'a Ref), Move(&'a str), Unlink(&'a Ref) }

pub(crate) struct Editor<'a> {
    repo: &'a Repo,
    roots: Roots<'a>,
}

impl<'a> Editor<'a> {
    pub fn new(repo: &'a Repo) -> Self { Self { repo, roots: Roots::new(repo) } }

    pub(crate) fn replacement(&self, r: &Ref, target: &str, edit: &Edit<'_>) -> Option<String> {
        let raw = r.raw.as_str();
        if r.origin.is_some() || raw.contains(['\r', '\n', '\0']) { return None; }
        let mut path = raw.split(['?', '#']).next()?;
        let decoded = percent_decode_str(path).decode_utf8().ok()?;
        let bases = self.roots.for_source(&r.from);
        let prefix = bases.iter().map(|(root, _)| root.prefix.as_str())
            .filter(|p| decoded.starts_with(p)).max_by_key(|p| p.len());
        if matches!(r.kind, RefKind::Mention | RefKind::Pattern(_)) || prefix.is_some_and(|p| p != "/") {
            if templated(&decoded) { return None; }
            if raw == path { path = trim_punctuation(path); }
        }
        let suffix = &raw[path.len()..];
        if let Edit::Move(old) = edit {
            let stem = path.strip_suffix(extension(old))?.strip_suffix('.')?;
            return Some(format!("{stem}.{}{suffix}", extension(target)));
        }
        let literal = matches!(r.kind, RefKind::Pattern(_) | RefKind::Mention | RefKind::Import);
        if literal && target.chars().any(|c| !c.is_alphanumeric() && !"_./-+@~ ".contains(c)) { return None; }
        let dir = self.repo.dirs.contains_key(target);
        if let Some(prefix) = prefix {
            for (root, base) in &bases {
                if root.prefix != prefix { continue; }
                let Some(base) = base else { continue; };
                for probe in &root.probes {
                    let Some(base) = clean(base, probe).filter(|p| below(target, p)) else { continue; };
                    let rel = target[base.len()..].trim_start_matches('/');
                    let mut next = if literal {
                        if !path.starts_with(prefix) { return None; }
                        format!("{prefix}{rel}")
                    } else {
                        format!("{prefix}{}", encode(path, rel))
                    };
                    if dir && path.ends_with('/') && !next.ends_with('/') { next.push('/'); }
                    next.push_str(suffix);
                    if resolve(self.repo, &r.from, &next, &r.kind, &bases).is_some_and(|(p, _, _, _)| p.as_deref() == Some(target)) {
                        return Some(next);
                    }
                }
            }
            if !prefix.starts_with('/') || !format!("/{target}").starts_with(prefix) { return None; }
            path = "/";
        }
        let mut next = rewrite_style(&r.from, path, target);
        if !dir && next.ends_with('/') { next.pop(); }
        if literal { next = next.replace("%20", " "); }
        if r.kind == RefKind::Import && !next.starts_with("./") && !next.starts_with("../") {
            next.insert_str(0, "./");
        }
        Some(next + suffix)
    }

    pub fn rewrite(&self, text: &str, refs: &[Ref], edits: &[(Edit<'_>, &str)]) -> Result<String> {
        let stale = || conflict(crate::tr!("repair.stale"));
        let targets = edits.iter().map(|(edit, target)| match edit {
            Edit::Unlink(_) => Ok(None),
            _ => existing(self.repo, target).map(Some).ok_or_else(stale),
        }).collect::<Result<Vec<_>>>()?;
        let source = &refs.first().ok_or_else(stale)?.from;
        let builtin = self.repo.settings.config.references.extensions.iter().any(|e| e.eq_ignore_ascii_case(extension(source)));
        let current;
        let refs = if edits.iter().any(|(edit, _)| !matches!(edit, Edit::Move(_))) {
            current = extract(self.repo, source, text, builtin, &self.roots);
            ensure!(edits.iter().all(|(edit, _)| match edit {
                Edit::Broken(hit) | Edit::Unlink(hit) => current.contains(hit),
                Edit::Move(_) => true,
            }), stale());
            &current[..]
        } else { refs };
        let lines: Vec<usize> = std::iter::once(0).chain(text.match_indices('\n').map(|(i, _)| i + 1)).collect();
        let offset = |r: &Ref| -> Option<usize> {
            let line = *lines.get(r.line.checked_sub(1)?)?;
            let mut col = 1;
            for (i, c) in text[line..].char_indices() {
                if col == r.col { return Some(line + i); }
                if c == '\n' || col > r.col { return None; }
                col += c.len_utf16();
            }
            (col == r.col).then_some(text.len())
        };
        let selected = |r: &Ref| edits.iter().position(|(edit, _)| match edit {
            Edit::Broken(hit) | Edit::Unlink(hit) => r == *hit,
            Edit::Move(path) => r.target.as_deref() == Some(*path),
        });
        let mut ops: Vec<(Range<usize>, String)> = Vec::new();
        for r in refs {
            let Some(n) = selected(r) else { continue };
            let start = offset(r).ok_or_else(stale)?;
            ensure!(text[start..].starts_with(&r.raw), stale());
            if let (Edit::Unlink(_), _) = edits[n] {
                ensure!(r.kind == RefKind::MdLink, unsupported(r));
                let (open, close) = inline_link(text, start).ok_or_else(|| unsupported(r))?;
                ensure!(!text[close.clone()].contains('\n'), unsupported(r));
                ops.push((open, String::new()));
                ops.push((close, String::new()));
            } else {
                let (edit, target) = &edits[n];
                ops.push((start..start + r.raw.len(), self.replacement(r, target, edit).ok_or_else(|| unsupported(r))?));
            }
        }
        ensure!(!ops.is_empty(), stale());
        ops.sort_by_key(|(range, _)| range.start);
        ensure!(ops.windows(2).all(|pair| pair[0].0.end <= pair[1].0.start), unsupported(&refs[0]));
        let mut output = String::with_capacity(text.len());
        let mut end = 0;
        for (range, replacement) in &ops {
            output.push_str(&text[end..range.start]);
            output.push_str(replacement);
            end = range.end;
        }
        output.push_str(&text[end..]);
        let mut expected = Vec::with_capacity(refs.len());
        for r in refs {
            let n = selected(r);
            if n.is_some_and(|n| matches!(edits[n].0, Edit::Unlink(_))) { continue; }
            let start = offset(r).ok_or_else(stale)?;
            ensure!(n.is_some() || !ops.iter().any(|(range, _)| range.contains(&start)), unsupported(r));
            let line = lines[r.line - 1];
            let shift: isize = ops.iter().filter(|(range, _)| range.start >= line && range.end <= start)
                .map(|(range, replacement)| replacement.encode_utf16().count() as isize - text[range.clone()].encode_utf16().count() as isize).sum();
            let mut after = r.clone();
            after.col = r.col.checked_add_signed(shift).ok_or_else(stale)?;
            if n.is_some() {
                after.raw = ops.iter().find(|(range, _)| range.start == start).map(|(_, replacement)| replacement.clone()).ok_or_else(stale)?;
            }
            let landed = n.or_else(|| edits.iter().position(|(edit, target)|
                matches!(edit, Edit::Move(_)) && r.broken && r.target.as_deref() == Some(*target)));
            if let Some((dest, ty)) = landed.and_then(|n| targets[n].as_ref()) {
                after.target = Some(dest.clone());
                after.target_type = *ty;
                after.broken = false;
            }
            expected.push(after);
        }
        ensure!(output.len() as u64 <= CONTENT_LIMIT && extract(self.repo, source, &output, builtin, &self.roots) == expected,
            unsupported(&refs[0]));
        Ok(output)
    }
}
