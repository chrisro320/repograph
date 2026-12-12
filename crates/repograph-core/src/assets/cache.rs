use super::{AssetPage, AssetQuery, CatalogFile, DuplicateGroup, Index, OrphanClass, order::{self, Ordered}};
use anyhow::Result;
use crate::{hygiene::HygieneView, refs::index::RefIndex, scan::Repo};
use std::{collections::VecDeque, mem::size_of, sync::{Arc, Mutex, Weak}};

const MAX_ENTRIES: usize = 8;
const MAX_BYTES: usize = 32 * 1024 * 1024;

#[derive(Default)]
pub struct PageCache(Mutex<State>);

#[derive(Default)]
struct State {
    dependencies: Option<Dependencies>,
    queries: VecDeque<Entry>,
    bytes: usize,
}
struct Dependencies {
    repo: Weak<Repo>,
    refs: Weak<RefIndex>,
    duplicates: Weak<Vec<DuplicateGroup>>,
    revision: Box<str>,
}
impl Dependencies {
    fn new(i: &Index, h: &HygieneView, revision: &str) -> Self {
        Self {
            repo: Arc::downgrade(&i.repo),
            refs: Arc::downgrade(&i.refs),
            duplicates: Arc::downgrade(&h.report().duplicates),
            revision: revision.into(),
        }
    }
    fn matches(&self, i: &Index, h: &HygieneView, revision: &str) -> bool {
        self.repo.as_ptr() == Arc::as_ptr(&i.repo)
            && self.refs.as_ptr() == Arc::as_ptr(&i.refs)
            && self.duplicates.as_ptr() == Arc::as_ptr(&h.report().duplicates)
            && self.revision.as_ref() == revision
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct Key<S> {
    terms: [Option<S>; 10],
    flags: Flags,
}
#[derive(Clone, Copy, PartialEq, Eq)]
struct Flags {
    descendants: bool,
    suggested: bool,
    collapse: bool,
    include_noise: bool,
    orphan_class: Option<OrphanClass>,
}
impl<'a> From<&AssetQuery<'a>> for Key<&'a str> {
    fn from(q: &AssetQuery<'a>) -> Self {
        Self {
            terms: [q.kind, q.zone, q.status, q.category, q.suggestion, q.tag, q.reference, q.cleanup, q.text, q.sort],
            flags: Flags {
                descendants: q.descendants,
                suggested: q.suggested,
                collapse: q.collapse,
                include_noise: q.include_noise,
                orphan_class: q.orphan_class,
            },
        }
    }
}
struct Entry {
    key: Key<Box<str>>,
    ordered: Arc<Ordered>,
    bytes: usize,
}
impl Entry {
    fn new(key: Key<&str>, ordered: Arc<Ordered>, bytes: usize) -> Self {
        Self {
            key: Key { terms: key.terms.map(|t| t.map(Box::from)), flags: key.flags },
            ordered,
            bytes,
        }
    }
    fn matches(&self, key: Key<&str>) -> bool {
        self.key.flags == key.flags
            && self.key.terms.iter().zip(key.terms).all(|(stored, term)| stored.as_deref() == term)
    }
}
impl State {
    fn matches(&self, i: &Index, h: &HygieneView, revision: &str) -> bool {
        self.dependencies.as_ref().is_some_and(|d| d.matches(i, h, revision))
    }
    fn hit(&mut self, key: Key<&str>) -> Option<Arc<Ordered>> {
        let at = self.queries.iter().position(|e| e.matches(key))?;
        let entry = self.queries.remove(at)?;
        let ordered = entry.ordered.clone();
        self.queries.push_front(entry);
        Some(ordered)
    }
    fn insert(&mut self, key: Key<&str>, ordered: Arc<Ordered>, bytes: usize) {
        if bytes > MAX_BYTES {
            return;
        }
        while self.queries.len() == MAX_ENTRIES || self.bytes + bytes > MAX_BYTES {
            self.bytes -= self.queries.pop_back().expect("cached query to evict").bytes;
        }
        self.bytes += bytes;
        self.queries.push_front(Entry::new(key, ordered, bytes));
    }
}

impl PageCache {
    pub fn page<'a>(
        &self,
        i: &'a Index,
        h: &'a HygieneView,
        c: &'a CatalogFile,
        revision: &str,
        q: &AssetQuery<'_>,
    ) -> Result<AssetPage<'a>> {
        Ok(self.ordered(i, h, c, revision, q)?.project(i, h, c, q))
    }

    fn ordered(&self, i: &Index, h: &HygieneView, c: &CatalogFile, revision: &str, q: &AssetQuery<'_>) -> Result<Arc<Ordered>> {
        let key = Key::from(q);
        {
            let mut cache = self.0.lock().unwrap();
            if !cache.matches(i, h, revision) {
                cache.dependencies = Some(Dependencies::new(i, h, revision));
                cache.queries.clear();
                cache.bytes = 0;
            }
            if let Some(ordered) = cache.hit(key) {
                return Ok(ordered);
            }
        }
        let ordered = Arc::new(order::build(i, h, c, q, true)?);
        if ordered.reusable {
            let bytes = ordered.bytes() + size_of::<Entry>()
                + key.terms.iter().flatten().map(|s| s.len()).sum::<usize>();
            let mut cache = self.0.lock().unwrap();
            if cache.matches(i, h, revision) {
                if let Some(reused) = cache.hit(key) {
                    return Ok(reused);
                }
                cache.insert(key, ordered.clone(), bytes);
            }
        }
        Ok(ordered)
    }
}

#[cfg(test)]
mod tests;
