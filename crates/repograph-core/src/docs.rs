use crate::{
    api::*,
    error::missing,
    index::Index,
    paths::name,
    scan::{ContentHash, FileEntry, Repo},
};
use anyhow::Result;
use pulldown_cmark::{Event, Options, Parser, Tag, TagEnd};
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
    excerpt: String,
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
pub struct Docs(BTreeMap<Arc<str>, Arc<Doc>>);

fn excerpt(md: &str) -> String {
    let options = Options::ENABLE_YAML_STYLE_METADATA_BLOCKS
        | Options::ENABLE_PLUSES_DELIMITED_METADATA_BLOCKS;
    let mut events = Parser::new_ext(md.trim_start_matches('\u{feff}'), options);
    let mut text = String::new();
    let mut length = 0;
    let mut space = false;
    let mut line_start = (0, 0);
    let mut line_has_word = false;
    let mut in_link = false;
    let mut truncated = false;
    while let Some(event) = events.next() {
        match event {
            Event::Start(
                tag @ (Tag::Heading { .. }
                | Tag::MetadataBlock(_)
                | Tag::CodeBlock(_)
                | Tag::Image { .. }
                | Tag::HtmlBlock),
            ) => {
                let end = tag.to_end();
                events.by_ref().find(|e| *e == Event::End(end));
            }
            Event::Start(Tag::Link { .. }) => in_link = true,
            Event::End(TagEnd::Link) => in_link = false,
            Event::Text(part) | Event::Code(part) => {
                for c in part.chars() {
                    if c.is_whitespace() {
                        space = !text.is_empty();
                        continue;
                    }
                    line_has_word |= !in_link && c.is_alphanumeric();
                    if truncated || length + usize::from(space) >= 120 {
                        if line_has_word {
                            text.push('…');
                            return text;
                        }
                        // A navigation line can exceed the limit; decide whether to keep it at its end.
                        truncated = true;
                        continue;
                    }
                    if space {
                        text.push(' ');
                        length += 1;
                        space = false;
                    }
                    text.push(c);
                    length += 1;
                }
            }
            end @ (Event::SoftBreak
            | Event::HardBreak
            | Event::End(TagEnd::Paragraph | TagEnd::Item)) => {
                if !line_has_word {
                    text.truncate(line_start.0);
                    length = line_start.1;
                    truncated = false;
                }
                if matches!(end, Event::End(_)) && !text.is_empty() {
                    return text;
                }
                line_start = (text.len(), length);
                line_has_word = false;
                space = !text.is_empty();
            }
            _ => (),
        }
    }
    if !line_has_word {
        text.truncate(line_start.0);
    }
    text
}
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
        Self::scan_with(repo, None)
    }
    pub(crate) fn scan_with(repo: &Repo, previous: Option<&Index>) -> Result<Self> {
        let docs: Result<Vec<_>> = repo
            .files
            .par_iter()
            .filter(|f| f.kind == FileKind::Doc)
            .map(|f| {
                if let Some(old) = previous
                    && let Some(entry) = old.repo.file(&f.path)
                    && entry.identity == f.identity
                    && let Some(doc) = old.docs.0.get(&f.path)
                {
                    return Ok(Some((f.path.clone(), doc.clone())));
                }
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
                    Arc::new(Doc {
                        title,
                        excerpt: excerpt(&markdown),
                        markdown,
                        invalid_utf8,
                        headings,
                    }),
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
        self.0.get(path).map(AsRef::as_ref)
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
            excerpt: &d.excerpt,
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

#[cfg(test)]
mod excerpt_tests {
    use super::excerpt;

    #[test]
    fn excerpts_start_at_prose_and_respect_unicode_boundaries() {
        assert_eq!(
            excerpt(
                "---\ntitle: metadata\n---\n\n# 標題\n\n---\n\n| --- |\n\n> 這是**第一段**，\n> 接著看[內容](a.md)。\n\n第二段"
            ),
            "這是第一段， 接著看內容。"
        );
        assert_eq!(excerpt("# 標題\n\n---\n\n"), "");
        assert_eq!(excerpt("|||\n第一行\n:::\n第二行"), "第一行 第二行");
        assert_eq!(excerpt(&"圖".repeat(150)), format!("{}…", "圖".repeat(120)));
    }

    #[test]
    fn skips_link_only_lines_but_retains_inline_link_text() {
        assert_eq!(
            excerpt(
                "# Title\n\n[**Back**](../) · [Index](index.md)\nSee [these examples](cases.md) first."
            ),
            "See these examples first."
        );
        assert_eq!(excerpt("[Back][home]\n\n[home]: ./"), "");
        assert_eq!(excerpt(&format!("[{}](index.md)\n\n正文", "長".repeat(200))), "正文");
    }
}
