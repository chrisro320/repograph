use crate::{
    api::Ref,
    refs::{deps::dependency, index::RefIndex},
    scan::{FileEntry, Repo},
};
use std::collections::HashSet;

#[derive(Clone, Copy)]
pub(super) struct Row<'a> {
    pub source: &'a FileEntry,
    pub r: &'a Ref,
    pub target: &'a str,
}

pub(super) fn rows<'a>(repo: &'a Repo, refs: &'a RefIndex) -> impl Iterator<Item = Row<'a>> {
    from_refs(repo, refs.iter())
}

pub(super) fn from_refs<'a>(
    repo: &'a Repo,
    refs: impl Iterator<Item = &'a Ref> + 'a,
) -> impl Iterator<Item = Row<'a>> {
    let mut last = None;
    let mut targets = HashSet::new();
    refs.filter_map(move |r| {
        let source = dependency(repo, r)?;
        let key = (source.ordinal, r.line);
        if last != Some(key) {
            targets.clear();
            last = Some(key);
        }
        let target = r.target.as_deref()?;
        targets.insert(target).then_some(Row { source, r, target })
    })
}
