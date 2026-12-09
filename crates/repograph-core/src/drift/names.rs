use super::{Evidence, History, managed, partial};
use crate::{api::FileKind, index::Index, scan::Repo};
use anyhow::Result;
use pulldown_cmark::{Event, Parser};
use std::{collections::{HashMap, HashSet}, sync::{Arc, atomic::{AtomicBool, Ordering}}};

fn word(c: char) -> bool { c == '_' || c.is_ascii_alphanumeric() }
fn words(line: &str) -> impl Iterator<Item=&str> { line.split(|c| !word(c)).filter(|s| s.len() >= 4) }
fn identifier(s: &str) -> Option<&str> {
    let mut last = None;
    for seg in s.split("::").flat_map(|p| p.split('.')) {
        if !seg.starts_with(|c: char| c == '_' || c.is_ascii_alphabetic()) || !seg.chars().all(word) { return None; }
        last = Some(seg);
    }
    last.filter(|s| s.len() >= 4)
}
pub(super) fn spans(source: &str, refs: &[crate::api::Ref]) -> Vec<(usize,String)> {
    let mut out = Vec::new();
    let (mut line, mut offset) = (1, 0);
    for (event, span) in Parser::new(source).into_offset_iter() {
        if let Event::Code(s) = event && let Some(name) = identifier(&s) {
            line += source.as_bytes()[offset..span.start].iter().filter(|&&b| b == b'\n').count();
            offset = span.start;
            let first = refs.partition_point(|r| r.line < line);
            if refs[first..].iter().take_while(|r| r.line == line).any(|r| r.raw == s.as_ref()) { continue; }
            out.push((line,name.into()));
        }
    }
    out
}
pub(super) fn exclude_present(index: &Index, missing: &mut HashSet<String>, cancel: &AtomicBool, complete: &mut bool) -> Result<()> {
    if missing.is_empty() { return Ok(()); }
    for file in index.contributions.values().flat_map(|p| p.files.values()) {
        for symbol in &file.symbols { for name in words(&symbol.name) { missing.remove(name); } }
    }
    let max_name = missing.iter().map(String::len).max().unwrap_or(0);
    for f in index.repo.files.iter().filter(|f| f.kind != FileKind::Doc && managed(&index.repo,f)) {
        if missing.is_empty() { break; }
        anyhow::ensure!(!cancel.load(Ordering::Relaxed), "superseded generation");
        let scanned = index.repo.open(&f.path).and_then(|fd| super::word_scan::scan(fd, missing, max_name, super::word_scan::LIMIT, cancel));
        anyhow::ensure!(!cancel.load(Ordering::Relaxed), "superseded generation");
        if !scanned.unwrap_or(false) { *complete = false; missing.clear(); break; }
    }
    Ok(())
}
pub(super) fn eligible_deleted(repo: &Repo, path: &str) -> bool {
    let settings = &repo.settings;
    let zone = settings.config.owner(path).map(|(i,_)| i);
    !repo.excluded_reference(path) && !settings.noise(path, false, zone)
        && settings.config.kind_override(path).unwrap_or_else(|| FileKind::of(path)) != FileKind::Doc
}
pub(super) fn evidence(git: &History<'_>, repo: &Repo, (since, head): (&str, &str), dirty: &HashSet<String>, names: &HashSet<&str>, policy: &mut HashMap<String, bool>, complete: &mut bool) -> HashMap<String,Evidence> {
    let mut found = HashMap::<String,(String,String)>::new();
    let paths = partial(git.changed_paths(since), complete);
    let paths: Vec<_> = paths.iter().filter_map(|(path, deleted)| {
        let eligible = if let Some(f) = repo.file(path) {
            f.kind != FileKind::Doc && managed(repo, f)
        } else if *deleted {
            if let Some(&allowed) = policy.get(path) { allowed } else {
                let allowed = eligible_deleted(repo, path);
                policy.insert(path.clone(), allowed);
                allowed
            }
        } else { false };
        eligible.then_some(path.as_str())
    }).collect();
    let mut safe_paths = HashMap::new();
    for chunk in paths.chunks(128) {
        let result = git.removed(since, chunk, |path, line| {
            for name in words(line) { if names.contains(name) && !found.contains_key(name) {
                let safe = safe_paths.get(path).copied().unwrap_or_else(|| {
                    let safe = partial(git.public_text(since,path),complete);
                    safe_paths.insert(path.to_owned(),safe);
                    safe
                });
                if !safe { break; }
                found.insert(name.into(), (path.into(), excerpt(line,name)));
            }}
        });
        partial(result, complete);
        if found.len() == names.len() { break; }
    }
    let changed: Vec<_> = found.values().map(|(p,_)| p.as_str()).filter(|p| dirty.contains(*p)).collect::<std::collections::BTreeSet<_>>().into_iter().collect();
    let mut uncommitted = HashSet::new();
    for chunk in changed.chunks(128) {
        partial(git.removed(head, chunk, |path, line| { for name in words(line) { if found.get(name).is_some_and(|(p,_)| path == p) { uncommitted.insert(name.to_owned()); } } }), complete);
    }
    found.into_iter().map(|(name,(path,text))| {
        let commit = if uncommitted.contains(&name) || head == since { None } else { partial(git.pickaxe(since,head,&name,&path),complete).map(Arc::new) };
        (name,Evidence {path,text,commit})
    }).collect()
}
fn excerpt(line: &str, name: &str) -> String {
    let pos = line.match_indices(name).find(|(i,_)| {
        let end = i + name.len();
        !line[..*i].ends_with(word) && !line[end..].starts_with(word)
    }).map_or(0, |(i,_)| i);
    let start = line[..pos].char_indices().rev().nth(64).map_or(0, |(i,_)| i);
    line[start..].chars().take(200).collect()
}
