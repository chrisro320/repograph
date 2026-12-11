mod manifest_edit;
mod movement;
pub use movement::UnitMoveInput;
pub(crate) use movement::{MovedUnit, UnitMove};

use crate::{
    api::*,
    config::UnitConfig,
    docs::{Docs, headings},
    error::missing,
    hygiene::HygieneView,
    index::Index,
    paths::{below, name, parents},
    scan::{FileEntry, Repo},
};
use anyhow::Result;
use serde::Serialize;
use std::{collections::HashMap, time::SystemTime};

pub struct Units(Vec<Unit>);
struct Unit {
    identity: UnitIdentity,
    ty: usize,
    group: usize,
    manifest: String,
    members: Vec<usize>,
    docs: usize,
    media: usize,
    bytes: u64,
    newest: SystemTime,
}
fn frontmatter(text: &str, key: &str) -> Option<String> {
    let mut lines = text.trim_start_matches('\u{feff}').lines();
    if lines.next()?.trim_end() != "---" {
        return None;
    }
    let mut value = None;
    for line in lines {
        if matches!(line.trim_end(), "---" | "...") {
            return value;
        }
        if let Some(s) = manifest_edit::field(line, key) {
            value = if s.starts_with('"') {
                serde_json::from_str::<String>(s).ok()
            } else if let Some(s) = s.strip_prefix('\'').and_then(|s| s.strip_suffix('\'')) {
                Some(s.replace("''", "'"))
            } else {
                Some(s.into())
            };
        }
    }
    None
}
fn selector(raw: &str, selector: &str, h1: Option<&str>) -> Option<String> {
    if selector == "h1" {
        h1.map(str::to_owned)
    } else {
        frontmatter(raw, selector.strip_prefix("frontmatter:")?)
    }
    .filter(|s| !s.is_empty())
}
fn manifest(
    repo: &Repo,
    docs: &Docs,
    ty: &UnitConfig,
    f: &FileEntry,
) -> Option<(Option<String>, Option<String>)> {
    const LIMIT: usize = 64 * 1024;
    let cached = docs.get(&f.path);
    let bytes;
    let raw = match cached {
        Some(doc) => doc.text_prefix(LIMIT)?,
        None => {
            bytes = repo.read_limited(f, LIMIT as u64).ok()?;
            match std::str::from_utf8(&bytes) {
                Ok(s) => s,
                Err(e)
                    if e.error_len().is_none() && bytes.len() == LIMIT && f.size > LIMIT as u64 =>
                {
                    std::str::from_utf8(&bytes[..e.valid_up_to()]).ok()?
                }
                Err(_) => return None,
            }
        }
    };
    if raw.as_bytes().contains(&0) {
        return None;
    }
    let computed;
    let h1 = if ty.title == "h1" || ty.status.as_deref() == Some("h1") {
        let hs = match cached.filter(|_| f.size == raw.len() as u64) {
            Some(d) => &d.headings,
            None => {
                computed = headings(raw);
                &computed
            }
        };
        hs.iter().find(|h| h.level == 1).map(|h| h.text.as_str())
    } else {
        None
    };
    Some((
        selector(raw, &ty.title, h1),
        ty.status.as_deref().and_then(|s| selector(raw, s, h1)),
    ))
}
fn group_index(ty: &UnitConfig, dir: &str, status: Option<&str>) -> usize {
    ty.groups.iter().position(|g| {
        g.under.as_ref().is_some_and(|p| below(dir, p))
            || status.is_some_and(|s| g.status.iter().any(|v| v == s))
    }).unwrap_or(ty.groups.len())
}
pub(crate) fn entry<'a>(repo: &'a Repo, dir: &str) -> Option<(usize, &'a UnitConfig, String, &'a FileEntry)> {
    repo.settings.config.units.iter().enumerate().find_map(|(i, ty)| {
        if !ty.roots.iter().any(|g| g.is_match(dir)) { return None; }
        let path = if dir.is_empty() { ty.manifest.clone() } else { format!("{dir}/{}", ty.manifest) };
        let f = repo.file(&path)?;
        Some((i, ty, path, f))
    })
}

impl Units {
    pub(crate) fn scan(repo: &mut Repo, docs: &Docs) -> Self {
        let mut units = Vec::new();
        let mut owners = HashMap::new();
        if repo.settings.config.units.is_empty() {
            return Self(units);
        }
        for dir in repo.dirs.keys() {
            if let Some((i, ty, path, f)) = entry(repo, dir) {
                let (title, status) = manifest(repo, docs, ty, f).unwrap_or_default();
                let group = group_index(ty, dir, status.as_deref());
                let matched = ty.groups.get(group);
                let status_label = status.as_ref().map(|s| {
                    matched.and_then(|g| g.status_labels.get(s))
                        .or_else(|| ty.status_labels.get(s))
                        .cloned()
                        .unwrap_or_else(|| s.clone().into())
                });
                let identity = UnitIdentity {
                    unit: UnitRef {
                        ty: ty.id.clone(),
                        id: dir.to_string(),
                        title: title.unwrap_or_else(|| name(dir).into()),
                    },
                    status,
                    status_label,
                    group: matched.map_or("other", |g| &g.id).into(),
                };
                owners.insert(dir.clone(), units.len());
                units.push(Unit {
                    identity,
                    ty: i,
                    group,
                    manifest: path,
                    members: Vec::new(),
                    docs: 0,
                    media: 0,
                    bytes: 0,
                    newest: f.mtime,
                });
            }
        }
        for (i, f) in repo.inventory_mut().files.iter_mut().enumerate() {
            if let Some(&id) = parents(&f.path).find_map(|p| owners.get(p)) {
                f.unit = Some(id);
                let u = &mut units[id];
                u.members.push(i);
                u.bytes += f.size;
                u.newest = u.newest.max(f.mtime);
                u.docs += usize::from(f.kind == FileKind::Doc && docs.get(&f.path).is_some());
                u.media += usize::from(f.kind.media());
            }
        }
        Self(units)
    }
    pub(crate) fn owner(&self, f: &FileEntry) -> Option<&UnitRef> {
        f.unit.map(|id| &self.0[id].identity.unit)
    }
}
#[derive(Serialize)]
pub struct UnitList<'a> {
    types: Vec<UnitType<'a>>,
}
#[derive(Serialize)]
struct UnitType<'a> {
    id: &'a str,
    label: &'a str,
    groups: Vec<UnitGroup<'a>>,
}
#[derive(Serialize)]
struct UnitGroup<'a> {
    id: &'a str,
    label: std::borrow::Cow<'a, str>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    accepts_moves: bool,
    units: Vec<Summary<'a>>,
    #[serde(skip)]
    display_order: u8,
}
#[derive(Serialize)]
struct Summary<'a> {
    #[serde(flatten)]
    common: Common<'a>,
    docs: usize,
    media: usize,
}
#[derive(Serialize)]
struct Common<'a> {
    #[serde(flatten)]
    identity: &'a UnitIdentity,
    files: usize,
    bytes: u64,
    mtime: String,
}
impl Unit {
    fn common(&self) -> Common<'_> {
        Common {
            identity: &self.identity,
            files: self.members.len(),
            bytes: self.bytes,
            mtime: timestamp(self.newest),
        }
    }
}
#[derive(Serialize)]
pub struct UnitDetail<'a> {
    #[serde(flatten)]
    common: Common<'a>,
    manifest: &'a str,
    docs: Vec<DocSummary<'a>>,
    linked_docs: Vec<DocSummary<'a>>,
    media: Vec<AssetItem<'a>>,
    other: Vec<Other<'a>>,
}
#[derive(Serialize)]
struct Other<'a> {
    path: &'a str,
    size: u64,
}
impl Index {
    pub fn unit_list(&self) -> UnitList<'_> {
        let types = self
            .repo
            .settings
            .config
            .units
            .iter()
            .enumerate()
            .map(|(i, c)| {
                let mut groups: Vec<_> = c
                    .groups
                    .iter()
                    .map(|g| UnitGroup {
                        id: &g.id,
                        label: std::borrow::Cow::Borrowed(g.label.get()),
                        accepts_moves: g.on_enter.is_some(),
                        units: Vec::new(),
                        display_order: u8::from(g.status.is_empty()),
                    })
                    .collect();
                groups.push(UnitGroup {
                    id: "other",
                    label: std::borrow::Cow::Owned(crate::tr!("units.other")),
                    accepts_moves: false,
                    units: Vec::new(),
                    display_order: 2,
                });
                for u in self.units.0.iter().filter(|u| u.ty == i) {
                    groups[u.group].units.push(Summary {
                        common: u.common(),
                        docs: u.docs,
                        media: u.media,
                    });
                }
                groups.sort_by_key(|g| g.display_order);
                UnitType {
                    id: &c.id,
                    label: c.label.get(),
                    groups,
                }
            })
            .collect();
        UnitList { types }
    }
    pub fn unit_detail<'a>(
        &'a self,
        c: &'a CatalogFile,
        h: &'a HygieneView,
        ty: &str,
        id: &str,
    ) -> Result<UnitDetail<'a>> {
        let u = self
            .units
            .0
            .iter()
            .find(|u| u.identity.unit.ty == ty && u.identity.unit.id == id)
            .ok_or_else(|| missing(id))?;
        let mut d = UnitDetail {
            common: u.common(),
            manifest: &u.manifest,
            docs: Vec::with_capacity(u.docs),
            linked_docs: Vec::new(),
            media: Vec::with_capacity(u.media),
            other: Vec::new(),
        };
        let mut seen = std::collections::HashSet::new();
        for link in self.refs.outbound_file(&u.manifest) {
            if let Some(path) = link.target.as_deref()
                && let Some(f) = self.repo.file(path)
                && f.kind == FileKind::Doc
                && self.units.owner(f).is_none_or(|owner| owner.id != u.identity.unit.id)
                && seen.insert(path)
                && let Some(doc) = self.doc_summary(c, f)
            {
                d.linked_docs.push(doc);
            }
        }
        let owners = crate::sets::ownership(c);
        let mut views = std::collections::HashMap::new();
        for &i in &u.members {
            let f = &self.repo.files[i];
            if f.kind == FileKind::Doc
                && let Some(doc) = self.doc_summary(c, f)
            {
                d.docs.push(doc);
            } else if f.kind.media() {
                let set = owners.get(f.path.as_ref()).copied();
                let reference = set.map(|s| {
                    views
                        .entry(s.info.id.as_str())
                        .or_insert_with(|| crate::sets::Presentation::new(&self.repo, s))
                        .reference(f)
                });
                d.media
                    .push(crate::assets::item(self, h, c, f, set, reference));
            } else {
                d.other.push(Other {
                    path: &f.path,
                    size: f.size,
                });
            }
        }
        Ok(d)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::i18n::{Locale, LocalizedText};

    #[test]
    fn unit_status_label_serializes_as_text_in_each_locale() {
        let label = LocalizedText::from_key("units.other", &[]);
        let identity = |status_label| UnitIdentity {
            unit: UnitRef { ty: "task".into(), id: "tasks/1".into(), title: "Task".into() },
            status: Some("other".into()),
            status_label: Some(status_label),
            group: "other".into(),
        };
        let current = serde_json::to_value(identity(label.clone())).unwrap();
        assert_eq!(current["status_label"], label.get_in(Locale::ZhTw));
        let en = serde_json::to_value(identity(label.get_in(Locale::En).into())).unwrap();
        let tw = serde_json::to_value(identity(label.get_in(Locale::ZhTw).into())).unwrap();
        assert_eq!(en["status_label"], "Other");
        assert_eq!(tw["status_label"], "其他");
    }
}
