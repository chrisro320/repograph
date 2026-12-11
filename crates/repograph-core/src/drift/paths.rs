use super::{DriftFinding, managed};
use crate::{api::{FileKind, Ref, RefKind}, error::{conflict, invalid, missing}, git::range::Moves, index::Index, paths::{below, normalize, parent, parents}, scan::{ContentHash, Repo}};
use anyhow::Result;
use percent_encoding::{AsciiSet, CONTROLS, utf8_percent_encode};

pub(super) fn broken(r: &Ref) -> Option<&str> {
    if r.broken && matches!(r.kind, RefKind::MdLink | RefKind::MdImage | RefKind::HtmlAttr | RefKind::Mention) { r.target.as_deref() } else { None }
}
fn rewrite_style(from: &str, raw: &str, target: &str) -> String {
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
    const ESCAPE: &AsciiSet = &CONTROLS.add(b' ').add(b'"').add(b'\'').add(b'(').add(b')').add(b'<').add(b'>').add(b'#').add(b'?').add(b'%').add(b'`').add(b'\\');
    let mut encoded = String::new();
    for c in next.chars() {
        if c.is_ascii() { encoded.extend(utf8_percent_encode(c.encode_utf8(&mut [0;4]), ESCAPE)); }
        else if path.contains('%') { encoded.push_str(&utf8_percent_encode(c.encode_utf8(&mut [0;4]), ESCAPE).to_string()); }
        else { encoded.push(c); }
    }
    encoded.push_str(suffix);
    encoded
}
fn departure(events: &[crate::git::range::Move], rank: Option<usize>) -> Option<&crate::git::range::Move> {
    match rank {
        None => events.first(),
        Some(rank) => events[..events.partition_point(|e| e.rank < rank)].last(),
    }
}
pub(super) fn finding(repo: &Repo, moves: &Moves, r: &Ref, old: &str) -> DriftFinding {
    let mut path = old.to_owned();
    let mut rank = None;
    let mut evidence = None;
    let mut deletion = None;
    loop {
        let next = moves.files.get(&path).and_then(|events| departure(events,rank)).map(|e| (path.len(),e,false)).or_else(|| {
            std::iter::once(path.as_str()).chain(parents(&path)).find_map(|dir| {
                if repo.dirs.contains_key(dir) { return None; }
                departure(moves.dirs.get(dir)?,rank).map(|e| (dir.len(),e,true))
            })
        });
        let Some((prefix,e,directory)) = next else { break; };
        let Some(dest) = &e.target else {
            if !directory { deletion = Some(e.commit.clone()); }
            break;
        };
        evidence.get_or_insert_with(|| e.commit.clone());
        rank = Some(e.rank);
        path.replace_range(..prefix,dest);
    }
    if deletion.is_none() && evidence.is_some() && (repo.file(&path).is_some() || repo.dirs.contains_key(path.as_str())) && !repo.excluded(&path) {
        return DriftFinding::Renamed { line:r.line, col:r.col, raw:r.raw.clone(), old_path:old.into(), replacement:rewrite_style(&r.from,&r.raw,&path), new_path:path, commit:evidence };
    }
    DriftFinding::Gone { line:r.line, col:r.col, raw:r.raw.clone(), old_path:old.into(), commit:deletion }
}
pub fn rewrite(index: &Index, path: &str, sha: &str, old: &str, new: &str) -> Result<String> {
    let repo = &index.repo;
    let f = repo.file(path).filter(|f| f.kind == FileKind::Doc && managed(repo,f)).ok_or_else(|| missing(path))?;
    let bytes = repo.read_limited(f, u64::MAX)?;
    let indexed = if crate::kinds::markdown(path) {
        index.docs.get(path).is_some_and(|d| d.sha256().to_string() == sha)
    } else { repo.unchanged(f) };
    if ContentHash::of(&bytes).to_string() != sha || !indexed { return Err(conflict(crate::tr!("drift.document_changed"))); }
    let text = String::from_utf8(bytes)?;
    if old.is_empty() || new.is_empty() || normalize(old)? != old || normalize(new)? != new || (repo.file(new).is_none() && !repo.dirs.contains_key(new)) { return Err(invalid(crate::tr!("drift.replacement_path"))); }
    let mut out = String::with_capacity(text.len());
    let mut starts = vec![0];
    starts.extend(text.match_indices('\n').map(|(i,_)| i+1));
    let mut end = 0;
    for r in index.refs.outbound_file(path) {
        let Some(target) = broken(r).filter(|t| below(t,old)) else { continue; };
        let line = *starts.get(r.line-1).ok_or_else(|| conflict(crate::tr!("drift.line_changed")))?;
        let mut col = 1;
        let offset = text[line..].char_indices().find_map(|(i,c)| { let prev=col; col+=c.len_utf16(); (prev==r.col).then_some(line+i) }).ok_or_else(|| conflict(crate::tr!("drift.reference_position_changed")))?;
        if offset < end || !text[offset..].starts_with(&r.raw) { return Err(conflict(crate::tr!("drift.reference_changed"))); }
        out.push_str(&text[end..offset]);
        out.push_str(&rewrite_style(path, &r.raw, &format!("{new}{}", &target[old.len()..])));
        end = offset + r.raw.len();
    }
    if end == 0 { return Err(conflict(crate::tr!("drift.no_broken_path"))); }
    out.push_str(&text[end..]);
    Ok(out)
}
