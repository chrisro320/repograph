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
use serde::Serialize;
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    sync::Arc,
};
pub struct Doc {
    markdown: String,
    invalid_utf8: Option<(usize, ContentHash)>,
    pub title: String,
    pub(crate) excerpt: String,
    pub headings: Vec<Heading>,
}
impl Doc {
    pub fn text_prefix(&self, limit: usize) -> Option<&str> {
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
pub struct Docs {
    files: BTreeMap<Arc<str>, Arc<Doc>>,
    recent: Vec<usize>,
}

pub struct ExtractedText {
    pub source: Arc<str>,
    pub text: Arc<str>,
}

fn find_folded(hay: &str, needle: &str) -> Option<usize> {
    let (h, n) = (hay.as_bytes(), needle.as_bytes());
    let first = *n.first()?;
    if n.len() > h.len() { return None; }
    (0..=h.len() - n.len()).find(|&i| h[i].eq_ignore_ascii_case(&first) && h[i..i + n.len()].eq_ignore_ascii_case(n))
}

fn snippet(text: &str, at: usize) -> String {
    let start = text.floor_char_boundary(at.saturating_sub(40));
    let end = text.ceil_char_boundary((at + 80).min(text.len()));
    let body = text[start..end].split_whitespace().collect::<Vec<_>>().join(" ");
    format!("{}{body}{}", if start > 0 { "…" } else { "" }, if end < text.len() { "…" } else { "" })
}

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
                if f.private_key || !crate::kinds::markdown(&f.path) {
                    return Ok(Some((f.ordinal, f.path.clone(), Arc::new(Doc {
                        title: name(&f.path).to_owned(),
                        markdown: String::new(),
                        headings: Vec::new(),
                        excerpt: String::new(),
                        invalid_utf8: None,
                    }))));
                }
                if let Some(old) = previous
                    && let Some(entry) = old.repo.file(&f.path)
                    && entry.identity == f.identity
                    && let Some(doc) = old.docs.files.get(&f.path)
                {
                    return Ok(Some((f.ordinal, f.path.clone(), doc.clone())));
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
                    f.ordinal,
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
        let docs = docs?;
        let mut recent = Vec::with_capacity(docs.len());
        let files = docs.into_iter().flatten().map(|(i, path, doc)| {
            recent.push(i);
            (path, doc)
        }).collect();
        recent.sort_unstable_by(|&a, &b| {
            let (a, b) = (&repo.files[a], &repo.files[b]);
            b.mtime.cmp(&a.mtime).then_with(|| a.path.cmp(&b.path))
        });
        Ok(Self { files, recent })
    }
    pub(crate) fn source(&self, p: &str) -> Option<&str> {
        if !crate::kinds::markdown(p) { return None; }
        self.files.get(p).map(|d| d.markdown.as_str())
    }
    pub fn title(&self, path: &str) -> Option<&str> {
        self.files.get(path).map(|d| d.title.as_str())
    }
    pub fn get(&self, path: &str) -> Option<&Doc> {
        self.files.get(path).map(AsRef::as_ref)
    }
    pub fn search<'a>(&'a self, query: &str, extracted: &'a BTreeMap<Arc<str>, ExtractedText>, limit: usize) -> Vec<ContentMatch<'a>> {
        let terms: Vec<&str> = query.split_whitespace().collect();
        let Some(&lead) = terms.first() else { return Vec::new() };
        let markdown = self.files.iter().filter_map(|(path, doc)| Some((path.as_ref(), doc.title.as_str(), self.source(path)?, None)));
        let plugins = extracted.iter().filter(|(path, _)| self.source(path).is_none())
            .map(|(path, e)| (path.as_ref(), self.title(path).unwrap_or_else(|| name(path)), e.text.as_ref(), Some(e.source.as_ref())));
        let phrase = terms.join(" ");
        let mut hits: Vec<_> = markdown.chain(plugins).filter_map(|(path, title, text, source)| {
            let mut rank = 0u8;
            for term in &terms {
                if find_folded(title, term).is_some() { continue; }
                rank = rank.max(if find_folded(path, term).is_some() { 1 } else { find_folded(text, term).map(|_| 2)? });
            }
            if rank == 2 && terms.len() > 1 && find_folded(text, &phrase).is_none() { rank = 3; }
            Some((rank, path, title, text, source))
        }).collect();
        hits.sort_by_key(|hit| hit.0);
        hits.into_iter().take(limit)
            .map(|(_, path, title, text, source)| ContentMatch { path, title, snippet: snippet(text, find_folded(text, lead).unwrap_or(0)), source })
            .collect()
    }
}
pub const DOC_PAGE_SIZE: usize = 50;

#[derive(Clone, Copy, Default, Serialize)]
pub struct MaturityCounts {
    discussing: usize,
    settled: usize,
    archived: usize,
    none: usize,
}

impl MaturityCounts {
    fn count(&mut self, maturity: Option<Maturity>) {
        *match maturity {
            Some(Maturity::Discussing) => &mut self.discussing,
            Some(Maturity::Settled) => &mut self.settled,
            Some(Maturity::Archived) => &mut self.archived,
            None => &mut self.none,
        } += 1;
    }
}

#[derive(Serialize)]
struct RecentDoc<'a> {
    path: &'a str,
    title: &'a str,
    mtime: String,
}

#[derive(Serialize)]
struct ShelfCategory<'a> {
    id: &'a str,
    label: &'a str,
    direct: MaturityCounts,
    #[serde(skip_serializing_if = "Option::is_none")]
    latest: Option<&'a str>,
}

#[derive(Default, Serialize)]
pub struct DocShelves<'a> {
    counts: MaturityCounts,
    recent: Vec<RecentDoc<'a>>,
    current: Vec<DocLink<'a>>,
    categories: Vec<ShelfCategory<'a>>,
    uncategorized: MaturityCounts,
    removed: BTreeMap<&'a str, MaturityCounts>,
    units: BTreeMap<&'a str, MaturityCounts>,
    suggestions: BTreeMap<&'a str, MaturityCounts>,
}

#[derive(Clone, Copy)]
pub enum DocScope<'a> {
    All,
    Category(&'a str),
    Uncategorized,
    Removed(&'a str),
    Unit(&'a str),
    Suggested(&'a str),
}

impl DocScope<'_> {
    fn matches(self, doc: Classification<'_>) -> bool {
        match self {
            Self::All => true,
            Self::Unit(id) => doc.unit.is_some_and(|u| u.id == id),
            _ if doc.unit.is_some() => false,
            Self::Category(id) => !doc.category_unknown && doc.category == Some(id),
            Self::Removed(id) => doc.category_unknown && doc.category == Some(id),
            Self::Uncategorized => doc.category.is_none(),
            Self::Suggested(id) => doc.category.is_none()
                && doc.suggestion.and_then(|s| s.category.as_deref()) == Some(id),
        }
    }
}

#[derive(Serialize)]
pub struct DocPage<'a> {
    docs: Vec<DocSummary<'a>>,
    total: usize,
    revision: &'a str,
}

impl Index {
    fn doc_classification<'a>(&'a self, c: &'a CatalogFile, f: &FileEntry) -> ClassifiedDoc<'a> {
        let meta = c.docs.get(f.path.as_ref());
        let target = meta.and_then(|m| m.replaced_by.as_deref());
        let replaced_by = target.and_then(|p| self.doc_link(p));
        ClassifiedDoc {
            classification: self.classification(c, f, Scope::Docs, None),
            maturity: meta.and_then(|m| m.maturity),
            maturity_source: meta.and_then(|m| m.maturity_source),
            pending_replaced_by: if replaced_by.is_none() { target } else { None },
            replaced_by,
        }
    }
    fn doc_link<'a>(&'a self, path: &'a str) -> Option<DocLink<'a>> {
        Some(DocLink { path, title: self.docs.title(path)? })
    }
    pub(crate) fn doc_summary<'a>(
        &'a self,
        c: &'a CatalogFile,
        f: &'a FileEntry,
    ) -> Option<DocSummary<'a>> {
        self.docs.get(&f.path).map(|d| self.summarize(f, d, self.doc_classification(c, f)))
    }
    fn summarize<'a>(
        &'a self, f: &'a FileEntry, d: &'a Doc, classification: ClassifiedDoc<'a>,
    ) -> DocSummary<'a> {
        let links = self.refs.outbound_file(&f.path);
        DocSummary {
            path: &f.path,
            title: &d.title,
            excerpt: &d.excerpt,
            classification,
            zone: self.repo.zone(f.zone).map(|(id, _)| id),
            size: f.size,
            mtime: timestamp(f.mtime),
            headings: d.headings.len(),
            outbound: links.len(),
            broken: links.iter().filter(|r| r.broken).count(),
        }
    }
    pub fn doc_summaries<'a>(&'a self, c: &'a CatalogFile) -> Vec<DocSummary<'a>> {
        self.docs
            .files
            .keys()
            .filter_map(|p| self.doc_summary(c, self.repo.file(p)?))
            .collect()
    }
    pub fn doc_shelves<'a>(&'a self, c: &'a CatalogFile) -> DocShelves<'a> {
        let nodes = &self.repo.settings.config.taxonomy.docs;
        let indices: HashMap<_, _> = nodes.iter().enumerate().map(|(i, n)| (n.id.as_str(), i)).collect();
        let mut shelves = DocShelves {
            categories: nodes.iter().map(|n| ShelfCategory {
                id: &n.id, label: n.label.get(), direct: MaturityCounts::default(), latest: None,
            }).collect(),
            ..Default::default()
        };
        for &i in &self.docs.recent {
            let f = &self.repo.files[i];
            let doc = self.doc_classification(c, f);
            let entry = doc.classification;
            shelves.counts.count(doc.maturity);
            if shelves.current.len() < 3 && doc.maturity == Some(Maturity::Settled)
                && doc.replaced_by.is_none() && doc.pending_replaced_by.is_none()
                && let Some(link) = self.doc_link(&f.path)
            {
                shelves.current.push(link);
            }
            if shelves.recent.len() < 5 {
                shelves.recent.push(RecentDoc {
                    path: &f.path, title: self.docs.title(&f.path).unwrap(), mtime: timestamp(f.mtime),
                });
            }
            let bucket = if let Some(unit) = entry.unit {
                shelves.units.entry(&unit.id).or_default()
            } else if let Some(id) = entry.category {
                if let Some(&index) = indices.get(id) {
                    let mut current = index;
                    while shelves.categories[current].latest.is_none() {
                        let category = &mut shelves.categories[current];
                        category.latest = self.docs.title(&f.path);
                        let Some((parent, _)) = category.id.rsplit_once('/') else { break };
                        current = indices[parent];
                    }
                    &mut shelves.categories[index].direct
                } else {
                    shelves.removed.entry(id).or_default()
                }
            } else {
                if let Some(target) = entry.suggestion.and_then(|s| s.category.as_deref()) {
                    shelves.suggestions.entry(target).or_default().count(doc.maturity);
                }
                &mut shelves.uncategorized
            };
            bucket.count(doc.maturity);
        }
        shelves
    }

    fn matching_docs<'a, 'q>(
        &'a self, c: &'a CatalogFile, scope: DocScope<'q>, maturity: Option<Option<Maturity>>,
    ) -> impl Iterator<Item = (&'a FileEntry, ClassifiedDoc<'a>)> + use<'a, 'q> {
        self.docs.recent.iter().filter_map(move |&i| {
            let f = &self.repo.files[i];
            let doc = self.doc_classification(c, f);
            (maturity.is_none_or(|m| m == doc.maturity) && scope.matches(doc.classification)).then_some((f, doc))
        })
    }

    pub fn doc_page<'a>(
        &'a self, c: &'a CatalogFile, revision: &'a str, scope: DocScope<'_>,
        maturity: Option<Option<Maturity>>, page: usize,
    ) -> DocPage<'a> {
        let offset = page.saturating_sub(1).saturating_mul(DOC_PAGE_SIZE);
        let mut groups = [Vec::new(), Vec::new(), Vec::new()];
        let mut total = 0;
        let end = offset.saturating_add(DOC_PAGE_SIZE);
        for &i in &self.docs.recent {
            let f = &self.repo.files[i];
            let meta = c.docs.get(f.path.as_ref());
            let state = meta.and_then(|m| m.maturity);
            if maturity.is_some_and(|m| m != state) || (!matches!(scope, DocScope::All)
                && !scope.matches(self.classification(c, f, Scope::Docs, None))) {
                continue;
            }
            total += 1;
            let rank = if state == Some(Maturity::Settled) {
                usize::from(meta.and_then(|m| m.replaced_by.as_ref()).is_some())
            } else { 2 };
            if groups[rank].len() < end {
                groups[rank].push(i);
            }
        }
        let docs = groups.into_iter().flatten().skip(offset).take(DOC_PAGE_SIZE)
            .filter_map(|i| self.doc_summary(c, &self.repo.files[i])).collect();
        DocPage { docs, total, revision }
    }

    pub fn doc_suggestion_paths<'a>(
        &'a self, c: &'a CatalogFile, id: &str, maturity: Option<Option<Maturity>>,
    ) -> Vec<&'a str> {
        self.matching_docs(c, DocScope::Suggested(id), maturity).map(|(f, _)| f.path.as_ref()).collect()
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
            replaces: c.docs.iter().filter(|(_, m)| m.replaced_by.as_deref() == Some(path))
                .filter_map(|(p, _)| self.doc_link(p)).collect(),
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

#[cfg(test)]
mod shelf_tests {
    use super::*;
    use crate::config::Settings;
    use std::{fs, time::SystemTime};

    #[test]
    fn shelves_count_descendants_without_moving_suggestions_and_pages_do_not_overlap() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        fs::write(root.join("repograph.toml"), r#"
            [taxonomy]
            docs = [{id="notes",label="筆記"},{id="notes/field",label="觀察"},{id="notes/field/site",label="測站"},{id="manual",label="指引"}]
            rules = [{scope="docs",glob="leaf*.md",category="notes/field/site"}, {scope="docs",glob="note*.md",category="notes"}]
        "#).unwrap();
        for name in (0..52).map(|n| format!("note-{n:02}.md"))
            .chain(["leaf.md".into(), "pending.md".into(), "removed.md".into()]) {
            let path = root.join(&name);
            fs::write(&path, format!("# {name}\n\n內文")).unwrap();
            fs::OpenOptions::new().write(true).open(path).unwrap().set_modified(SystemTime::UNIX_EPOCH).unwrap();
        }
        let i = Index::build(root.into(), Settings::load(root, None).unwrap()).unwrap();
        let mut c = CatalogFile::default();
        let suggestion: Suggestion = serde_json::from_value(serde_json::json!({
            "category":"notes", "maturity":"settled", "tags":[], "needs_vision":false,
            "reason":"", "confidence":1.0, "by":"test", "at":""
        })).unwrap();
        c.docs.entry("pending.md".into()).or_default().suggestion = Some(suggestion.clone());
        let removed = c.docs.entry("removed.md".into()).or_default();
        removed.category = Some("gone".into());
        removed.category_source = Some(CatalogSource::Human);
        let archived = c.docs.entry("note-00.md".into()).or_default();
        archived.maturity = Some(Maturity::Archived);
        archived.suggestion = Some(suggestion);
        let shelves = i.doc_shelves(&c);
        assert_eq!(shelves.recent.len(), 5);
        assert_eq!(shelves.categories[0].latest, Some("leaf.md"));
        assert_eq!(shelves.categories[0].direct.none, 51);
        assert_eq!(shelves.categories[0].direct.archived, 1);
        assert_eq!(shelves.categories[1].latest, Some("leaf.md"));
        assert_eq!(shelves.categories[1].direct.none, 0);
        assert_eq!(shelves.categories[2].latest, Some("leaf.md"));
        assert_eq!(shelves.categories[2].direct.none, 1);
        assert!(shelves.categories[3].latest.is_none());
        assert_eq!(shelves.uncategorized.none, 1);
        assert_eq!(shelves.removed["gone"].none, 1);
        assert_eq!(shelves.suggestions["notes"].none, 1);
        let first = i.doc_page(&c, "r", DocScope::Category("notes"), None, 1);
        let second = i.doc_page(&c, "r", DocScope::Category("notes"), None, 2);
        assert_eq!((first.total, first.docs.len(), second.docs.len()), (52, 50, 2));
        assert_eq!((first.docs[49].path, second.docs[0].path), ("note-49.md", "note-50.md"));
        assert_eq!(i.doc_page(&c, "r", DocScope::All, None, 2).docs.len(), 5);
        assert_eq!(i.doc_page(&c, "r", DocScope::Category("notes"), Some(None), 1).total, 51);
        assert_eq!(i.doc_suggestion_paths(&c, "notes", None), ["pending.md"]);
        assert_eq!(i.doc_page(&c, "r", DocScope::Suggested("notes"), None, 1).docs[0].path, "pending.md");
        assert!(i.doc_suggestion_paths(&c, "notes", Some(Some(Maturity::Settled))).is_empty());
        c.docs.entry("note-51.md".into()).or_default().maturity = Some(Maturity::Settled);
        let old = c.docs.entry("note-50.md".into()).or_default();
        old.maturity = Some(Maturity::Settled);
        old.replaced_by = Some("note-51.md".into());
        let first = i.doc_page(&c, "r", DocScope::Category("notes"), None, 1);
        assert_eq!((first.docs[0].path, first.docs[1].path), ("note-51.md", "note-50.md"));
        let second = i.doc_page(&c, "r", DocScope::Category("notes"), None, 2);
        assert_eq!((second.docs[0].path, second.docs[1].path), ("note-48.md", "note-49.md"));
        let current = i.doc_shelves(&c).current;
        assert_eq!(current.iter().map(|d| d.path).collect::<Vec<_>>(), ["note-51.md"]);
    }
}

#[cfg(test)]
mod search_tests {
    use super::*;
    use crate::config::Settings;
    use std::fs;

    #[test]
    fn content_search_folds_case_keeps_cjk_boundaries_and_merges_plugin_text() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        fs::write(root.join("guide.md"), format!("# Guide\n\n{} The Tower Defense 規則 here", "前言".repeat(30))).unwrap();
        fs::write(root.join("kanban-spec.pdf"), b"%PDF-1.4").unwrap();
        fs::write(root.join("data.csv"), "key,source").unwrap();
        fs::write(root.join("notes.md"), "kanban board notes").unwrap();
        fs::write(root.join("a.md"), "# Alpha\n\nnotes about the board").unwrap();
        let i = Index::build(root.into(), Settings::load(root, None).unwrap()).unwrap();
        let plugin: Arc<str> = "文件外掛".into();
        let extracted: BTreeMap<Arc<str>, ExtractedText> = [
            ("guide.md", "tower kanban"),
            ("kanban-spec.pdf", "Hermes Kanban multi-agent 看板"),
            ("data.csv", "key source 设置"),
        ].into_iter().map(|(path, text)| (path.into(), ExtractedText { source: plugin.clone(), text: text.into() })).collect();
        let found = |q: &str| i.docs.search(q, &extracted, 20).into_iter()
            .map(|m| (m.path.to_owned(), m.title.to_owned(), m.snippet, m.source.map(str::to_owned))).collect::<Vec<_>>();
        let tower = found("tOWER 規則");
        assert_eq!(tower.len(), 1);
        assert_eq!((tower[0].0.as_str(), tower[0].1.as_str(), tower[0].3.as_deref()), ("guide.md", "Guide", None));
        assert!(tower[0].2.starts_with('…') && tower[0].2.contains("The Tower Defense 規則 here"));
        assert_eq!(found("guide tower").len(), 1);
        assert!(found("tower missing").is_empty());
        assert!(found("  ").is_empty());
        assert_eq!(found("KANBAN 看板"), [("kanban-spec.pdf".into(), "kanban-spec.pdf".into(), "Hermes Kanban multi-agent 看板".into(), Some("文件外掛".into()))]);
        assert_eq!(found("kanban").iter().map(|m| m.0.as_str()).collect::<Vec<_>>(), ["kanban-spec.pdf", "notes.md"]);
        assert_eq!(found("board notes").iter().map(|m| m.0.as_str()).collect::<Vec<_>>(), ["notes.md", "a.md"]);
        assert_eq!(found("设置")[0].1, "data.csv");
    }
}
