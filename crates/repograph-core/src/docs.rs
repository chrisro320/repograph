use crate::{
    api::*,
    error::missing,
    index::Index,
    paths::name,
    scan::{ContentHash, FileEntry, Repo},
};
use anyhow::Result;
use pulldown_cmark::{Event, Parser, Tag, TagEnd};
use rayon::prelude::*;
use std::{
    collections::{BTreeMap, HashSet},
    sync::Arc,
};
pub struct Doc {
    markdown: String,
    // Lossy decoding discards the original bytes; retain their digest in that case.
    invalid_utf8: Option<(usize, ContentHash)>,
    pub title: String,
    pub headings: Vec<Heading>,
}
impl Doc {
    /// Return original UTF-8, never a lossy replacement, up to the byte limit.
    pub(crate) fn text_prefix(&self, limit: usize) -> Option<&str> {
        if self.invalid_utf8.is_some_and(|(pos, _)| pos < limit) {
            return None;
        }
        Some(&self.markdown[..self.markdown.floor_char_boundary(limit)])
    }
    pub(crate) fn sha256(&self) -> ContentHash {
        self.invalid_utf8.map_or_else(
            || ContentHash::of(self.markdown.as_bytes()),
            |(_, hash)| hash,
        )
    }
}
pub struct Docs(BTreeMap<Arc<str>, Doc>);
pub(crate) fn headings(md: &str) -> Vec<Heading> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut active = None;
    let mut prev = 0;
    let mut line = 1;
    for (event, span) in Parser::new(md).into_offset_iter() {
        match event {
            Event::Start(Tag::Heading { level, .. }) => {
                line += md[prev..span.start].bytes().filter(|b| *b == b'\n').count();
                prev = span.start;
                active = Some((level as u8, String::new(), line));
            }
            Event::Text(t) | Event::Code(t) => {
                if let Some((_, text, _)) = &mut active {
                    text.push_str(&t);
                }
            }
            Event::SoftBreak | Event::HardBreak => {
                if let Some((_, text, _)) = &mut active {
                    text.push(' ');
                }
            }
            Event::End(TagEnd::Heading(_)) => {
                if let Some((level, text, line)) = active.take() {
                    let base: String = text
                        .to_lowercase()
                        .chars()
                        .filter(|c| c.is_alphanumeric() || matches!(c, ' ' | '-' | '_'))
                        .map(|c| if c == ' ' { '-' } else { c })
                        .collect();
                    let mut slug = base.clone();
                    let mut n = 1;
                    while !seen.insert(slug.clone()) {
                        slug = format!("{base}-{n}");
                        n += 1;
                    }
                    out.push(Heading {
                        level,
                        text,
                        slug,
                        line,
                    });
                }
            }
            _ => (),
        }
    }
    out
}
impl Docs {
    pub fn scan(repo: &Repo) -> Result<Self> {
        let docs: Result<Vec<_>> = repo
            .files
            .par_iter()
            .filter(|f| f.kind == FileKind::Doc)
            .map(|f| {
                let bytes = match repo.read_limited(f, u64::MAX) {
                    Err(e)
                        if crate::error::vanished(&e)
                            || repo.settings.is_unit_manifest(&f.path) =>
                    {
                        return Ok(None);
                    }
                    r => r?,
                };
                let (markdown, invalid_utf8) = match String::from_utf8(bytes) {
                    Ok(s) => (s, None),
                    Err(e) => (
                        String::from_utf8_lossy(e.as_bytes()).into_owned(),
                        Some((e.utf8_error().valid_up_to(), ContentHash::of(e.as_bytes()))),
                    ),
                };
                let headings = headings(&markdown);
                let title = headings
                    .iter()
                    .find(|h| h.level == 1)
                    .map_or_else(|| name(&f.path).to_owned(), |h| h.text.clone());
                Ok(Some((
                    f.path.clone(),
                    Doc {
                        title,
                        markdown,
                        invalid_utf8,
                        headings,
                    },
                )))
            })
            .collect();
        Ok(Self(docs?.into_iter().flatten().collect()))
    }
    pub(crate) fn source(&self, p: &str) -> Option<&str> {
        self.0.get(p).map(|d| d.markdown.as_str())
    }
    pub fn title(&self, path: &str) -> Option<&str> {
        self.0.get(path).map(|d| d.title.as_str())
    }
    pub(crate) fn get(&self, path: &str) -> Option<&Doc> {
        self.0.get(path)
    }
}
impl Index {
    fn doc_classification<'a>(&'a self, c: &'a CatalogFile, f: &FileEntry) -> ClassifiedDoc<'a> {
        let meta = c.docs.get(f.path.as_ref());
        ClassifiedDoc {
            classification: self.classification(c, f, Scope::Docs, None),
            maturity: meta.and_then(|m| m.maturity),
            maturity_source: meta.and_then(|m| m.maturity_source),
        }
    }
    pub(crate) fn doc_summary<'a>(
        &'a self,
        c: &'a CatalogFile,
        f: &'a FileEntry,
    ) -> Option<DocSummary<'a>> {
        let d = self.docs.get(&f.path)?;
        let links = self.refs.outbound_file(&f.path);
        Some(DocSummary {
            path: &f.path,
            title: &d.title,
            classification: self.doc_classification(c, f),
            zone: self.repo.zone(f.zone).map(|(id, _)| id),
            size: f.size,
            mtime: timestamp(f.mtime),
            headings: d.headings.len(),
            outbound: links.len(),
            broken: links.iter().filter(|r| r.broken).count(),
        })
    }
    pub fn doc_summaries<'a>(&'a self, c: &'a CatalogFile) -> Vec<DocSummary<'a>> {
        self.docs
            .0
            .keys()
            .filter_map(|p| self.doc_summary(c, self.repo.file(p)?))
            .collect()
    }
    pub fn doc_detail<'a>(
        &'a self,
        c: &'a CatalogFile,
        revision: &'a str,
        path: &'a str,
    ) -> Result<DocDetail<'a>> {
        let d = self.docs.get(path).ok_or_else(|| missing(path))?;
        let f = self.repo.file(path).ok_or_else(|| missing(path))?;
        let r = self.refs.query(&self.repo, path);
        Ok(DocDetail {
            path,
            title: &d.title,
            classification: self.doc_classification(c, f),
            revision,
            markdown: &d.markdown,
            headings: &d.headings,
            links: r.outbound,
            inbound: r.inbound,
        })
    }
}
