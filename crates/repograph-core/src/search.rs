use crate::{
    refs::extracted::{Contribution, Contributions, Origin, Symbol},
    scan::Repo,
    text,
};
use rayon::prelude::*;
use regex::{Regex, RegexBuilder};
use serde::Serialize;
use std::{
    cmp::Reverse,
    collections::BinaryHeap,
    sync::{Arc, Mutex},
    time::Instant,
};

pub const MAX_HITS: usize = 50;

struct PathKey {
    start: usize,
    basename: usize,
}

pub struct Paths {
    folded: String,
    keys: Vec<PathKey>,
}

impl Paths {
    pub fn build(repo: &Repo) -> Self {
        let mut folded = String::with_capacity(repo.files.iter().map(|f| f.path.len()).sum());
        let mut keys = Vec::with_capacity(repo.files.len());
        for f in &repo.files {
            let start = folded.len();
            folded.extend(f.path.chars().flat_map(char::to_lowercase));
            let basename = folded[start..].rfind('/').map_or(start, |i| start + i + 1);
            keys.push(PathKey { start, basename });
        }
        Self { folded, keys }
    }

    pub fn search<'a>(&self, repo: &'a Repo, query: &str, limit: usize) -> Vec<FileHit<'a>> {
        let query = query.trim().to_lowercase();
        let ranked = self.keys.iter().enumerate().filter_map(|(i, key)| {
            let f = &repo.files[i];
            if !repo.visible(f) { return None; }
            let end = self.keys.get(i + 1).map_or(self.folded.len(), |next| next.start);
            let score = if let Some(s) = fuzzy(&self.folded[key.basename..end], &query) { (true, s) }
                else { (false, fuzzy(&self.folded[key.start..end], &query)?) };
            Some((!hidden(repo, i), score, Reverse(f.path.len()), Reverse(i)))
        });
        best(ranked, limit).into_iter().map(|(visible, _, _, Reverse(i))| FileHit {
            path: &repo.files[i].path, hidden: !visible,
        }).collect()
    }
}

fn hidden(repo: &Repo, i: usize) -> bool {
    let f = &repo.files[i];
    f.noise || f.git_ignored
}

fn fuzzy(candidate: &str, needle: &str) -> Option<i64> {
    if needle.is_empty() { return None; }
    let mut from = 0;
    let mut score = 0;
    for c in needle.chars() {
        let gap = candidate[from..].find(c)?;
        let at = from + gap;
        let boundary = at == 0 || candidate[..at].ends_with(|c: char| !c.is_alphanumeric());
        score += 12 * i64::from(gap == 0) + 8 * i64::from(boundary) - gap.min(8) as i64;
        from = at + c.len_utf8();
    }
    Some(score + 40 * i64::from(candidate.contains(needle)) + 80 * i64::from(candidate == needle))
}

fn best<T: Ord>(rows: impl Iterator<Item = T>, limit: usize) -> Vec<T> {
    let limit = limit.min(MAX_HITS);
    let mut heap = BinaryHeap::with_capacity(limit);
    for row in rows {
        if heap.len() < limit { heap.push(Reverse(row)); }
        else if let Some(mut worst) = heap.peek_mut() && row > worst.0 { *worst = Reverse(row); }
    }
    heap.into_sorted_vec().into_iter().map(|Reverse(row)| row).collect()
}

#[derive(Serialize)]
pub struct FileHit<'a> { pub path: &'a str, pub hidden: bool }

struct Declaration {
    key: String,
    file: Arc<str>,
    number: usize,
    contribution: Arc<Contribution>,
}

#[derive(Default)]
pub struct Symbols(Vec<Declaration>);

#[derive(Serialize)]
pub struct SymbolHit<'a> {
    pub path: &'a str,
    pub origin: &'a Origin,
    #[serde(flatten)]
    pub symbol: &'a Symbol,
}

impl Symbols {
    pub fn build(contributions: &Contributions) -> Self {
        let mut rows = Vec::new();
        for contribution in contributions.values() {
            for (path, file) in &contribution.files {
                for (number, symbol) in file.symbols.iter().enumerate() {
                    rows.push(Declaration { key: symbol.name.to_lowercase(), file: path.clone(), number, contribution: contribution.clone() });
                }
            }
        }
        Self(rows)
    }

    pub fn search(&self, query: &str, limit: usize) -> Vec<SymbolHit<'_>> {
        let query = query.trim().to_lowercase();
        let ranked = self.0.iter().enumerate().filter_map(|(i, d)| Some((fuzzy(&d.key, &query)?, Reverse(d.key.len()), Reverse(i))));
        best(ranked, limit).into_iter().map(|(_, _, Reverse(i))| {
            let d = &self.0[i];
            SymbolHit { path: &d.file, origin: &d.contribution.origin, symbol: &d.contribution.files[&d.file].symbols[d.number] }
        }).collect()
    }
}

pub fn rerank_text(index: &crate::index::Index, path: &str, line: Option<usize>) -> Option<String> {
    let file = index.repo.file(path)?;
    if file.private_key || file.git_ignored || !index.repo.unchanged(file) { return None; }
    let body = match text::read(&index.repo, file) {
        Ok(body) => Some(body),
        Err(e) if matches!(e.downcast_ref::<crate::error::DomainError>(), Some(crate::error::DomainError::Binary)) => {
            index.repo.open(path).ok()?;
            None
        }
        Err(_) => return None,
    };
    if !index.repo.unchanged(file) { return None; }
    let name = file.path.rsplit('/').next()?;
    let mut text = name.to_owned();
    let extracted = index.contributions.values().filter_map(|c| c.files.get(path));
    let doc = index.docs.get(path);
    let heading = line.and_then(|line| doc?.headings.iter().rev().find(|h| h.line <= line));
    let declaration = line.and_then(|line| extracted.clone().flat_map(|f| &f.symbols)
        .filter_map(|s| Some((s.line?.get(), &s.name)))
        .filter(|(at, _)| *at <= line).max_by_key(|(at, _)| *at));
    let context = match (heading, declaration) {
        (Some(h), Some((at, name))) if at > h.line => Some(name.as_str()),
        (Some(h), _) => Some(h.text.as_str()),
        (_, Some((_, name))) => Some(name.as_str()),
        _ => doc.map(|d| d.title.as_str()),
    };
    if let Some(context) = context.filter(|context| *context != name) {
        text.push('\n');
        text.extend(context.chars().take(400));
    }
    let at = line.unwrap_or(1).saturating_sub(1);
    let snippet = body.as_deref().and_then(|body| window(body, at))
        .or_else(|| extracted.filter_map(|f| f.text_excerpt.as_deref()).find_map(|body| window(body, at)));
    if let Some(snippet) = snippet {
        text.push('\n');
        text.push_str(snippet);
    }
    Some(text)
}

fn window(body: &str, line: usize) -> Option<&str> {
    let anchor = body.split_inclusive('\n').take(line).map(str::len).sum::<usize>();
    if anchor == body.len() { return None; }
    let start = body[..anchor].char_indices().rev().nth(199).map_or(0, |(i, _)| i);
    let end = body[start..].char_indices().nth(400).map_or(body.len(), |(i, _)| start + i);
    Some(body[start..end].trim())
}

#[derive(Serialize)]
pub struct TextHit<'a> {
    pub path: &'a str,
    pub line: usize,
    pub column: usize,
    pub snippet: String,
    pub ranges: Vec<[usize; 2]>,
    pub excerpt: Option<&'a str>,
}

fn matching_line<'a>(pattern: &Regex, path: &'a str, line: &str, index: usize, excerpt: Option<&'a str>) -> Option<TextHit<'a>> {
    let found = pattern.find(line)?;
    let start = line[..found.start()].char_indices().rev().nth(31).map_or(0, |(i, _)| i);
    let end = line[found.end()..].char_indices().nth(72).map_or(line.len(), |(i, _)| found.end() + i);
    let snippet = &line[start..end];
    let ranges = pattern.find_iter(snippet).map(|m| {
        let offset = snippet[..m.start()].encode_utf16().count();
        [offset, offset + m.as_str().encode_utf16().count()]
    }).collect();
    Some(TextHit { path, line: index + 1, column: line[..found.start()].encode_utf16().count() + 1, snippet: snippet.to_owned(), ranges, excerpt })
}

pub fn content<'a>(repo: &'a Repo, contributions: &'a Contributions, query: &str, include_noise: bool, limit: usize, deadline: Instant) -> (Vec<TextHit<'a>>, bool) {
    let query = query.trim();
    if query.is_empty() { return (Vec::new(), false); }
    let pattern = RegexBuilder::new(&regex::escape(query)).case_insensitive(true).build().expect("bounded literal");
    let limit = limit.min(MAX_HITS);
    let hits = Mutex::new(Vec::with_capacity(limit));
    let complete = repo.files.par_iter().try_for_each(|f| {
        if Instant::now() >= deadline { return Err(()); }
        if (!include_noise && hidden(repo, f.ordinal)) || f.private_key || !repo.visible(f) { return Ok(()); }
        let scan = |body: &str, excerpt| {
            for (n, line) in body.lines().enumerate() {
                if Instant::now() >= deadline { return Err(()); }
                if let Some(hit) = matching_line(&pattern, &f.path, line, n, excerpt) {
                    let mut hits = hits.lock().expect("search results");
                    if hits.len() == limit { return Err(()); }
                    hits.push(hit);
                }
            }
            Ok(())
        };
        for contribution in contributions.values() {
            if let Some(text) = contribution.files.get(&f.path).and_then(|item| item.text_excerpt.as_deref()) && repo.unchanged(f) {
                scan(text, Some(contribution.origin.plugin_id.as_str()))?;
            }
        }
        if f.size <= text::LIMIT && let Ok(body) = text::read(repo, f) { scan(&body, None)?; }
        Ok(())
    });
    let mut hits = hits.into_inner().expect("search results");
    hits.sort_unstable_by_key(|h| (h.path, h.excerpt, h.line));
    (hits, complete.is_err())
}

pub mod terms;
