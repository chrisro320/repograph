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
use std::{borrow::Cow, collections::HashMap, time::SystemTime};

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
// Frontmatter is a leading, delimited block. Do not read similarly named body text.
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
        if line.starts_with(char::is_whitespace) {
            continue;
        }
        if let Some((k, v)) = line.split_once(':')
            && k.trim_end() == key
        {
            let s = v.trim();
            value = if s.starts_with('"') {
                serde_json::from_str::<String>(s).ok()
            } else if let Some(s) = s.strip_prefix('\'').and_then(|s| s.strip_suffix('\'')) {
                Some(s.replace("''", "'"))
            } else {
                Some(s.split_once(" #").map_or(s, |(v, _)| v).trim_end().into())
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
    dir: &str,
) -> Result<(String, Option<String>)> {
    let raw = match docs.source(&f.path) {
        Some(s) => Cow::Borrowed(s),
        None => {
            let bytes = repo.read_limited(f, u64::MAX)?;
            Cow::Owned(
                String::from_utf8(bytes)
                    .unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned()),
            )
        }
    };
    let computed;
    let h1 = if ty.title == "h1" || ty.status.as_deref() == Some("h1") {
        let hs = match docs.get(&f.path) {
            Some(d) => &d.headings,
            None => {
                computed = headings(&raw);
                &computed
            }
        };
        hs.iter().find(|h| h.level == 1).map(|h| h.text.as_str())
    } else {
        None
    };
    let title = selector(&raw, &ty.title, h1).unwrap_or_else(|| name(dir).into());
    Ok((
        title,
        ty.status.as_deref().and_then(|s| selector(&raw, s, h1)),
    ))
}
impl Units {
    pub(crate) fn scan(repo: &mut Repo, docs: &Docs) -> Result<Self> {
        let mut units = Vec::new();
        let mut owners = HashMap::new();
        if repo.settings.config.units.is_empty() {
            return Ok(Self(units));
        }
        for dir in repo.dirs.keys() {
            for (i, ty) in repo.settings.config.units.iter().enumerate() {
                if !ty.roots.iter().any(|g| g.0.is_match(dir.as_ref())) {
                    continue;
                }
                let path = if dir.is_empty() {
                    ty.manifest.clone()
                } else {
                    format!("{dir}/{}", ty.manifest)
                };
                let Some(f) = repo.file(&path) else { continue };
                let (title, status) = match manifest(repo, docs, ty, f, dir) {
                    Err(e) if crate::error::vanished(&e) => continue,
                    r => r?,
                };
                let status_label = status
                    .as_ref()
                    .map(|s| ty.status_labels.get(s).unwrap_or(s).clone());
                let group = ty
                    .groups
                    .iter()
                    .position(|g| {
                        g.under.as_ref().is_some_and(|p| below(dir, p))
                            || status.as_ref().is_some_and(|s| g.status.contains(s))
                    })
                    .unwrap_or(ty.groups.len());
                let identity = UnitIdentity {
                    unit: UnitRef {
                        ty: ty.id.clone(),
                        id: dir.to_string(),
                        title,
                    },
                    status,
                    status_label,
                    group: ty.groups.get(group).map_or("other", |g| &g.id).into(),
                };
                owners.insert(dir.as_ref(), units.len());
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
                break;
            }
        }
        for (i, f) in repo.files.iter_mut().enumerate() {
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
        Ok(Self(units))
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
    label: &'a str,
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
                        label: &g.label,
                        units: Vec::new(),
                        display_order: u8::from(g.status.is_empty()),
                    })
                    .collect();
                groups.push(UnitGroup {
                    id: "other",
                    label: "其他",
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
                // Assignment uses declaration order; display puts status groups before location groups.
                groups.sort_by_key(|g| g.display_order);
                UnitType {
                    id: &c.id,
                    label: &c.label,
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
            media: Vec::with_capacity(u.media),
            other: Vec::new(),
        };
        for &i in &u.members {
            let f = &self.repo.files[i];
            if f.kind == FileKind::Doc
                && let Some(doc) = self.doc_summary(c, f)
            {
                d.docs.push(doc);
            } else if f.kind.media() {
                d.media.push(crate::assets::item(self, h, c, f));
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
