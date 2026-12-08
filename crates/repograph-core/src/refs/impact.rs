use super::{extract::extract, index::{Grade, source_role}, resolve::{Roots, resolve}};
use crate::{api::{Ref, RefKind, RefSource, TargetType}, config::Pattern, impact::Metric, index::Index, kinds::extension, scan::{CONTENT_LIMIT, Repo}};
use std::time::Instant;

fn same_pattern(a: &Pattern, b: &Pattern) -> bool {
    a.id == b.id && a.regex.0.as_str() == b.regex.0.as_str() && a.extensions == b.extensions && a.probes == b.probes
}

pub(crate) fn compare(index: &Index, next: &Repo, zones: &[Option<usize>], deadline: Instant, metric: &mut Metric) -> Option<Vec<bool>> {
    let before = &index.repo.settings.config.references;
    let after = &next.settings.config.references;
    let patterns: Vec<_> = after.patterns.iter().filter(|p| !before.patterns.iter().any(|b| same_pattern(b, p))).collect();
    let changed_roots: Vec<_> = after.roots.iter().filter(|r| !before.roots.contains(r)).collect();
    let roots_changed = before.roots != after.roots;
    let resolvers_changed = before.resolvers != after.resolvers;
    let root_hit = |r: &Ref| roots_changed && (if changed_roots.is_empty() { after.roots.iter().any(|p| r.raw.starts_with(&p.prefix)) } else { changed_roots.iter().any(|p| r.raw.starts_with(&p.prefix)) } || r.raw.starts_with('%'));
    let mut roots = None;
    let mut hard = vec![false; next.files.len()];
    for f in &next.files {
        if Instant::now() >= deadline { return None; }
        if !next.visible(f) || f.private_key || next.settings.is_metadata(&f.path) { continue; }
        let rows = index.refs.outbound_file(&f.path);
        let role = next.zone(zones[f.ordinal]).map(|(_,z)| z.role);
        let source = source_role(next.settings.noisy_path(&f.path, false), role);
        if source != RefSource::Official && !rows.iter().any(|r| r.broken) { continue; }
        let ext = extension(&f.path);
        let builtin = after.extensions.iter().any(|s| s.eq_ignore_ascii_case(ext));
        let new_ext = builtin && !before.extensions.iter().any(|s| s.eq_ignore_ascii_case(ext));
        let new_pattern = patterns.iter().any(|p| p.scans(ext, builtin));
        let decoded = rows.iter().any(|r| matches!(r.kind, RefKind::MdLink | RefKind::MdImage) && (roots_changed || resolvers_changed) && r.raw.contains(['&', '\\']));
        let kind = next.settings.config.kind_override(&f.path).unwrap_or(f.kind);
        let mut mark = |r: &Ref, target: &str| {
            if Grade::new(source, kind, r).hard && let Some(t) = next.file(target) { hard[t.ordinal] = true; }
        };
        let mut parsed = false;
        if (new_ext || new_pattern || decoded) && f.size <= CONTENT_LIMIT {
            let bytes;
            let text = if let Some(doc) = index.docs.source(&f.path) { doc.into() } else {
                bytes = match next.read_limited(f, CONTENT_LIMIT + 1) {
                    Ok(b) => b,
                    Err(e) if crate::error::vanished(&e) || next.settings.is_unit_manifest(&f.path) => continue,
                    Err(_) => return None,
                };
                if bytes.len() as u64 > CONTENT_LIMIT { continue; }
                String::from_utf8_lossy(&bytes)
            };
            if new_ext || decoded || patterns.iter().any(|p| p.scans(ext, builtin) && p.regex.0.is_match(&text)) {
                let roots = roots.get_or_insert_with(|| Roots::build(next, Some((&before.resolvers, &index.refs.resolvers)), || Instant::now() < deadline));
                for r in extract(next, &f.path, &text, builtin, roots) {
                    if let Some(p) = r.target.as_deref().filter(|_| matches!(r.target_type, TargetType::File | TargetType::Dir)) {
                        mark(&r, p);
                        let at = rows.partition_point(|old| (old.line, old.col) < (r.line,r.col));
                        if rows[at..].iter().take_while(|old| (old.line,old.col) == (r.line,r.col)).any(|old| old.origin.is_none() && old.broken && old.raw == r.raw) { metric.add(&f.path, 1); }
                    }
                }
                parsed = true;
            }
        }
        for r in rows {
            if parsed && r.origin.is_none() { continue; }
            if r.origin.is_none() && (resolvers_changed || root_hit(r)) {
                if Instant::now() >= deadline { return None; }
                let roots = roots.get_or_insert_with(|| Roots::build(next, Some((&before.resolvers, &index.refs.resolvers)), || Instant::now() < deadline));
                let target = roots.resolvers.target(next, &f.path, &r.raw, &r.kind).or_else(|| {
                    resolve(next, &f.path, &r.raw, &r.kind, &roots.for_source(&f.path)).and_then(|(p, ty, _, _)| p.filter(|_| matches!(ty, TargetType::File | TargetType::Dir)))
                });
                if let Some(p) = target { mark(r, &p); if r.broken { metric.add(&f.path, 1); } }
            } else if !r.broken && let Some(p) = &r.target { mark(r, p); }
        }
    }
    Some(hard)
}
