use super::*;
use crate::{hygiene::HygieneView, scan::Repo, sets::{Presentation, ownership, role}};
use std::{collections::{HashMap, HashSet}, mem::{size_of, size_of_val}, num::NonZeroUsize};

pub(super) struct Ordered {
    rows: Vec<Entry>,
    sets: Vec<SetEntry>,
    pub(super) reusable: bool,
}
struct Entry {
    file: usize,
    set: Option<NonZeroUsize>,
}
struct SetEntry {
    id: Box<str>,
    collapsed: Option<Collapsed>,
}
struct Collapsed {
    matching_members: Option<Box<[usize]>>,
    previews: [Option<NonZeroUsize>; 3],
    kinds: MediaKinds,
}
impl Collapsed {
    fn new(repo: &Repo, reference: SetRef<'_>) -> Self {
        let ordinal = |path: &str| {
            repo.files.binary_search_by(|f| f.path.as_ref().cmp(path)).expect("indexed set member")
        };
        Self {
            matching_members: reference.matching_members.map(|members| {
                members.into_iter().map(ordinal).collect()
            }),
            previews: reference.previews.map(|path| path.and_then(|p| NonZeroUsize::new(ordinal(p) + 1))),
            kinds: reference.kinds,
        }
    }
    fn reference<'a>(&self, repo: &'a Repo, set: &'a AssetSet, file: &FileEntry) -> SetRef<'a> {
        let path = |ordinal: usize| repo.files[ordinal].path.as_ref();
        SetRef {
            id: &set.info.id,
            title: &set.info.title,
            state: set.info.state,
            role: role(&repo.settings.config.sets, set.roles.get(file.path.as_ref()).map(String::as_str), &file.path, file.kind).0,
            size: set.members.len(),
            matching_size: self.matching_members.as_ref().map(|members| members.len()),
            matching_members: self.matching_members.as_ref().map(|members| {
                members.iter().copied().map(path).collect()
            }),
            previews: self.previews.map(|slot| slot.map(|n| path(n.get() - 1))),
            kinds: self.kinds,
        }
    }
}

struct Match<'a> {
    file: &'a FileEntry,
    set: Option<&'a AssetSet>,
    inbound: usize,
}

pub(super) fn build(
    i: &Index, h: &HygieneView, c: &CatalogFile, q: &AssetQuery<'_>, mut reusable: bool,
) -> Result<Ordered> {
    let sort = q.sort.unwrap_or("path");
    let desc = sort.starts_with('-');
    let key = sort.strip_prefix('-').unwrap_or(sort);
    if !matches!(key, "path" | "size" | "mtime" | "inbound") {
        return Err(invalid("invalid asset sort"));
    }
    let needle = q.text.filter(|s| !s.is_empty()).map(str::to_lowercase);
    let filtered = q.kind.is_some()
        || q.zone.is_some()
        || q.status.is_some()
        || q.category.is_some()
        || q.suggested
        || q.suggestion.is_some()
        || q.tag.is_some()
        || q.reference.is_some()
        || q.cleanup.is_some()
        || needle.is_some()
        || !q.include_noise
        || q.orphan_class.is_some();
    let owners = ownership(c);
    let mut rows = Vec::new();
    let mut seen_sets = HashSet::new();
    let mut matching_members = HashMap::<&str, HashSet<&str>>::new();
    for f in &i.repo.files {
        let set = owners.get(f.path.as_ref()).copied();
        if q.collapse && !filtered && set.is_some_and(|s| seen_sets.contains(s.info.id.as_str())) {
            continue;
        }
        let Some(r) = matching_row(i, h, c, f, set, q, needle.as_deref(), &mut reusable) else {
            continue;
        };
        if q.orphan_class.is_some_and(|class| !r.matches_orphan(class)) {
            continue;
        }
        if q.collapse && let Some(s) = set {
            if filtered {
                matching_members.entry(s.info.id.as_str()).or_default().insert(f.path.as_ref());
            }
            if !seen_sets.insert(s.info.id.as_str()) {
                continue;
            }
        }
        rows.push(Match { file: r.file, set, inbound: r.inbound });
    }
    let mut views = HashMap::new();
    if q.collapse {
        for r in &mut rows {
            if let Some(s) = r.set {
                let view = if filtered {
                    Presentation::matching(
                        &i.repo,
                        s,
                        matching_members.get(s.info.id.as_str()).expect("matching set members"),
                    )
                } else {
                    Presentation::new(&i.repo, s)
                };
                if view.cover != r.file.path.as_ref() {
                    r.file = i.repo.file(view.cover).expect("indexed set cover");
                    if key == "inbound" {
                        r.inbound = i.refs.usage(&r.file.path).inbound;
                    }
                }
                views.insert(s.info.id.as_str(), view);
            }
        }
    }
    if key == "path" && views.is_empty() {
        if desc {
            rows.reverse();
        }
    } else {
        rows.sort_unstable_by(|a, b| {
            if q.collapse && a.set.is_some() != b.set.is_some() {
                return b.set.is_some().cmp(&a.set.is_some());
            }
            let ord = match key {
                "path" => a.file.path.cmp(&b.file.path),
                "size" => a.file.size.cmp(&b.file.size),
                "mtime" => a.file.mtime.cmp(&b.file.mtime),
                _ => a.inbound.cmp(&b.inbound),
            };
            let ord = if desc { ord.reverse() } else { ord };
            ord.then_with(|| a.file.path.cmp(&b.file.path))
        });
    }
    let mut sets = Vec::new();
    let mut slots = HashMap::new();
    let rows = rows.into_iter().map(|r| Entry {
        file: r.file.ordinal,
        set: r.set.map(|s| *slots.entry(s.info.id.as_str()).or_insert_with(|| {
            sets.push(SetEntry {
                id: s.info.id.as_str().into(),
                collapsed: views.remove(s.info.id.as_str()).map(|view| {
                    Collapsed::new(&i.repo, view.reference(r.file))
                }),
            });
            NonZeroUsize::new(sets.len()).expect("set slot")
        })),
    }).collect();
    Ok(Ordered { rows, sets, reusable })
}

impl Ordered {
    pub(super) fn bytes(&self) -> usize {
        size_of::<Self>() + self.rows.capacity() * size_of::<Entry>()
            + self.sets.capacity() * size_of::<SetEntry>()
            + self.sets.iter().map(|entry| {
                entry.id.len() + entry.collapsed.as_ref()
                    .and_then(|v| v.matching_members.as_ref()).map_or(0, |v| size_of_val(v.as_ref()))
            }).sum::<usize>()
    }
    pub(super) fn project<'a>(
        &self,
        i: &'a Index,
        h: &'a HygieneView,
        c: &'a CatalogFile,
        q: &AssetQuery<'_>,
    ) -> AssetPage<'a> {
        let position = q.set_at.map_or_else(
            || q.path_at.and_then(|path| self.rows.iter().position(|r| i.repo.files[r.file].path.as_ref() == path)),
            |id| self.rows.iter().position(|r| r.set.is_some_and(|n| self.sets[n.get() - 1].id.as_ref() == id)),
        );
        let next_set = position.filter(|_| q.set_at.is_some() && q.collapse)
            .map(|at| at + 1).filter(|&next| next < self.sets.len());
        let (layout, layout_width) = if q.layout {
            let (ratios, widths) = self.rows.iter().map(|r| {
                let file = &i.repo.files[r.file];
                match (file.width, file.height) {
                    (Some(w), Some(h)) if w != 0 && h != 0 => (
                        (h as f64 / w as f64 * 1000.0).round().max(1.0) as u32,
                        u32::try_from(w).unwrap_or(u32::MAX),
                    ),
                    _ => (0, 0),
                }
            }).unzip();
            (Some(ratios), Some(widths))
        } else {
            (None, None)
        };
        let mut views = HashMap::new();
        let items = self.rows.iter().skip(q.offset).take(q.limit.min(500)).map(|r| {
            let file = &i.repo.files[r.file];
            let owner = r.set.map(|n| &self.sets[n.get() - 1]);
            let set = owner.map(|entry| &c.sets[entry.id.as_ref()]);
            let reference = owner.zip(set).map(|(entry, s)| {
                if let Some(view) = &entry.collapsed {
                    view.reference(&i.repo, s, file)
                } else {
                    views.entry(s.info.id.as_str()).or_insert_with(|| Presentation::new(&i.repo, s)).reference(file)
                }
            });
            Row::new(i, h, c, file, set).item(i, reference)
        }).collect();
        AssetPage { total: self.rows.len(), offset: q.offset, layout, layout_width, position, next_set, items }
    }
}
