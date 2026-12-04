//! Read-only work orders. Submission and human review share catalog transactions with HTTP.
use crate::{
    api::*,
    index::Index,
    kinds::extension,
    paths::{name, parent},
    scan::FileEntry,
    taxonomy::tag_counts,
};
use anyhow::Result;
use serde::Serialize;
use std::{collections::HashMap, fmt::Write};
#[derive(Serialize)]
pub struct Batch<'a> {
    pub scope: Scope,
    pub taxonomy: &'a [Node],
    pub tags: Vec<TagCount<'a>>,
    pub guide: &'a str,
    pub remaining: usize,
    pub items: Vec<Item<'a>>,
}
#[derive(Serialize)]
pub struct Item<'a> {
    pub path: &'a str,
    kind: FileKind,
    ext: String,
    zone: Option<&'a str>,
    zone_role: Option<ZoneRole>,
    size: u64,
    width: Option<usize>,
    height: Option<usize>,
    unit: Option<&'a UnitRef>,
    rule_category: Option<&'a str>,
    siblings: Vec<&'a str>,
    inbound: Vec<Clue<'a>>,
    excerpt: Option<String>,
}
#[derive(Serialize)]
struct Clue<'a> {
    from: &'a str,
    line: usize,
    text: String,
}
pub fn pending<'a>(
    i: &'a Index,
    c: &CatalogFile,
    scope: Scope,
    roles: &[ZoneRole],
    offset: usize,
    limit: usize,
) -> Result<Batch<'a>> {
    let cfg = &i.repo.settings;
    let owners = (scope == Scope::Assets).then(|| crate::sets::ownership(c));
    let candidates = i.repo.files.iter().filter(|f| {
        if Scope::of(f.kind) != Some(scope) {
            return false;
        }
        let role = i.repo.zone(f.zone).map(|(_, z)| z.role);
        let wanted = if roles.is_empty() {
            match scope {
                Scope::Assets => matches!(role, Some(ZoneRole::Production | ZoneRole::Experiment)),
                // Every indexed doc counts toward coverage, process notes included.
                Scope::Docs => true,
            }
        } else {
            role.is_some_and(|r| roles.contains(&r))
        };
        wanted
            && match scope {
                Scope::Assets => {
                    let set = owners
                        .as_ref()
                        .and_then(|m| m.get(f.path.as_ref()).copied());
                    let entry = i.classification(c, f, scope, set);
                    entry.suggestion.is_none()
                        && matches!(entry.category_source, None | Some("rule"))
                }
                Scope::Docs => {
                    i.docs.get(&f.path).is_some()
                        && c.docs.get(f.path.as_ref()).is_none_or(|m| {
                            m.suggestion.is_none()
                                && (m.category.is_none()
                                    || m.category_source.is_none()
                                    || m.maturity.is_none())
                        })
                }
            }
    });
    let mut candidates = candidates.skip(offset);
    let mut items = Vec::new();
    let mut siblings = HashMap::new();
    for f in candidates.by_ref().take(limit) {
        let dir = parent(&f.path);
        let names = siblings.entry(dir).or_insert_with(|| {
            let prefix = if dir.is_empty() {
                String::new()
            } else {
                format!("{dir}/")
            };
            let start = i
                .repo
                .files
                .partition_point(|f| f.path.as_ref() < prefix.as_str());
            i.repo.files[start..]
                .iter()
                .take_while(|f| f.path.starts_with(&prefix))
                .filter(|f| parent(&f.path) == dir)
                .take(9)
                .map(|f| name(&f.path))
                .collect::<Vec<_>>()
        });
        let mut item = clues(i, f)?;
        item.siblings = names
            .iter()
            .copied()
            .filter(|p| *p != name(&f.path))
            .take(8)
            .collect();
        items.push(item);
    }
    Ok(Batch {
        scope,
        taxonomy: cfg.config.taxonomy.nodes(scope),
        tags: tag_counts(&i.repo, c),
        guide: cfg.guide.as_deref().unwrap_or(""),
        remaining: candidates.count(),
        items,
    })
}
/// One inbound line is a hint, not the source: a minified or JSONL line can run to megabytes.
const CLUE_CHARS: usize = 300;
fn clues<'a>(i: &'a Index, f: &'a FileEntry) -> Result<Item<'a>> {
    let mut inbound = Vec::new();
    for r in i.refs.inbound_file(&f.path) {
        if inbound
            .iter()
            .any(|h: &Clue| h.from == r.from.as_ref() && h.line == r.line)
        {
            continue;
        }
        let bytes;
        let raw = if let Some(s) = i.docs.source(&r.from) {
            std::borrow::Cow::Borrowed(s)
        } else {
            let Some(source) = i.repo.file(&r.from) else {
                continue;
            };
            bytes = match i.repo.read_limited(source, 2 * 1024 * 1024) {
                Err(e) if crate::error::vanished(&e) => continue,
                r => r?,
            };
            String::from_utf8_lossy(&bytes)
        };
        if let Some(line) = raw.lines().nth(r.line - 1) {
            inbound.push(Clue {
                from: &r.from,
                line: r.line,
                text: line.trim().chars().take(CLUE_CHARS).collect(),
            });
        }
        if inbound.len() == 5 {
            break;
        }
    }
    let excerpt = i.docs.get(&f.path).map(|d| {
        let mut s = d.title.clone();
        for h in &d.headings {
            let _ = write!(s, "\n{} {}", "#".repeat(h.level as usize), h.text);
        }
        s.push_str("\n\n");
        s.extend(i.docs.source(&f.path).unwrap_or("").chars().take(1500));
        s
    });
    let zone = i.repo.zone(f.zone);
    Ok(Item {
        path: &f.path,
        kind: f.kind,
        ext: extension(&f.path).to_ascii_lowercase(),
        zone: zone.map(|(id, _)| id),
        zone_role: zone.map(|(_, z)| z.role),
        size: f.size,
        width: f.width,
        height: f.height,
        unit: i.units.owner(f),
        rule_category: i.rule(f),
        siblings: Vec::new(),
        inbound,
        excerpt,
    })
}
