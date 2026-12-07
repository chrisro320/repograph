use crate::{
    api::*,
    index::Index,
    kinds::extension,
    paths::{name, parent},
    scan::{ContentHash, FileEntry},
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
    pub guide: std::borrow::Cow<'a, str>,
    pub remaining: usize,
    pub items: Vec<Item<'a>>,
}
#[derive(Serialize)]
pub struct Item<'a> {
    pub path: &'a str,
    pub sha256: ContentHash,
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
    #[serde(rename = "match")]
    how: RefMatch,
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
        if i.indexed_scope(f, f.scope) != Some(scope) || !i.repo.classifiable_content(f) {
            return false;
        }
        if !roles.is_empty()
            && !i
                .repo
                .zone(f.zone)
                .is_some_and(|(_, z)| roles.contains(&z.role))
        {
            return false;
        }
        match scope {
            Scope::Assets => {
                let set = owners
                    .as_ref()
                    .and_then(|m| m.get(f.path.as_ref()).copied());
                let entry = i.classification(c, f, scope, set);
                entry.category.is_none() && entry.suggestion.is_none()
            }
            Scope::Docs => {
                c.docs.get(f.path.as_ref()).is_none_or(|m| {
                    i.repo.pending_suggestion(f, m.suggestion.as_ref()).is_none()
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
    const GUIDE: &str = include_str!("../guides/classification.md");
    let taxonomy = cfg.config.taxonomy.nodes(scope);
    let guide = match cfg.guide.as_deref().filter(|s| !s.trim().is_empty()) {
        None => GUIDE.into(),
        Some(project) if taxonomy.is_empty() => format!("{GUIDE}\n{project}").into(),
        Some(project) => project.into(),
    };
    Ok(Batch {
        scope,
        taxonomy,
        tags: tag_counts(&i.repo, c),
        guide,
        remaining: candidates.count(),
        items,
    })
}
const CLUE_CHARS: usize = 300;
fn clues<'a>(i: &'a Index, f: &'a FileEntry) -> Result<Item<'a>> {
    let mut inbound = Vec::new();
    let direct_doc = |r: &&crate::api::Ref| {
        r.target.as_deref() == Some(f.path.as_ref()) && i.docs.get(&r.from).is_some()
    };
    let refs = || i.refs.inbound_file(&f.path);
    for r in refs().filter(direct_doc).chain(refs().filter(|r| !direct_doc(r))) {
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
                how: if r.target.as_deref() == Some(f.path.as_ref()) {
                    RefMatch::Exact
                } else {
                    RefMatch::ViaDir
                },
                text: line.trim().chars().take(CLUE_CHARS).collect(),
            });
        }
        if inbound.len() == 5 {
            break;
        }
    }
    let (sha256, excerpt) = if crate::kinds::markdown(&f.path) && let Some(d) = i.docs.get(&f.path) {
        let mut s = d.title.clone();
        for h in &d.headings {
            let _ = write!(s, "\n{} {}", "#".repeat(h.level as usize), h.text);
        }
        s.push_str("\n\n");
        s.extend(i.docs.source(&f.path).unwrap_or("").chars().take(1500));
        (d.sha256(), Some(s))
    } else {
        (i.repo.live_hash(&f.path)?, None)
    };
    let zone = i.repo.zone(f.zone);
    Ok(Item {
        path: &f.path,
        sha256,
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
