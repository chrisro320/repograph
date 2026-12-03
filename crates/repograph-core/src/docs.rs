use crate::{
    api::*,
    error::missing,
    index::Index,
    paths::name,
    scan::{FileEntry, Repo},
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
    pub title: String,
    pub headings: Vec<Heading>,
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
                    Err(e) if crate::error::vanished(&e) => return Ok(None),
                    r => r?,
                };
                let markdown = String::from_utf8(bytes)
                    .unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned());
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
            classification: self.classification(c, f, Scope::Docs),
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
    pub fn doc_detail<'a>(&'a self, c: &'a CatalogFile, path: &'a str) -> Result<DocDetail<'a>> {
        let d = self.docs.get(path).ok_or_else(|| missing(path))?;
        let f = self.repo.file(path).ok_or_else(|| missing(path))?;
        let r = self.refs.query(&self.repo, path);
        Ok(DocDetail {
            path,
            title: &d.title,
            classification: self.doc_classification(c, f),
            markdown: &d.markdown,
            headings: &d.headings,
            links: r.outbound,
            inbound: r.inbound,
        })
    }
}
