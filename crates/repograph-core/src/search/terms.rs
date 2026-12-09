use super::{FileHit, MAX_HITS, SymbolHit, TextHit, best, hidden, text};
use crate::index::Index;
use regex::{Regex, RegexBuilder, RegexSet, RegexSetBuilder};
use std::{cmp::Reverse, sync::LazyLock, time::Instant};

const MAX_TERMS: usize = 12;
const EAST_ASIAN: &str = r"[\p{scx:Han}\p{scx:Hiragana}\p{scx:Katakana}\p{scx:Hangul}]";
static RUNS: LazyLock<Regex> = LazyLock::new(|| Regex::new(&format!(r"(?P<cjk>[[\pL\pN]&&{EAST_ASIAN}]+)|[[\pL\pN]--{EAST_ASIAN}]+")).expect("Unicode runs"));

pub fn split(query: &str) -> Vec<String> {
    let mut terms = Vec::new();
    for run in RUNS.captures_iter(query) {
        let word = &run[0];
        let mut add = |term: &str| {
            let term = term.to_lowercase();
            if !terms.contains(&term) { terms.push(term); }
            terms.len() == MAX_TERMS
        };
        if run.name("cjk").is_some() {
            let mut starts = word.char_indices().map(|(at, _)| at).chain([word.len()]);
            if let Some(mut end) = starts.nth(1) {
                let mut start = 0;
                let mut count = 1;
                for next in starts {
                    if add(&word[start..next]) { return terms; }
                    count += 1;
                    start = end;
                    end = next;
                }
                if (3..=4).contains(&count) && add(word) { return terms; }
            }
        } else if word.chars().nth(1).is_some() && add(word) { return terms; }
    }
    terms
}

#[derive(Clone, Copy)]
pub enum Kind { All, Files, Symbols, Text }

#[derive(Default)]
pub struct Results<'a> {
    pub files: Vec<FileHit<'a>>,
    pub symbols: Vec<SymbolHit<'a>>,
    pub text: Vec<TextHit<'a>>,
    pub partial: bool,
}

type Mask = u16;

fn terms_in(set: &RegexSet, text: &str) -> Mask {
    set.matches(text).into_iter().fold(0, |mask, i| mask | 1 << i)
}

#[derive(Default)]
struct Frequency([u64; MAX_TERMS]);

fn bits(mut mask: Mask) -> impl Iterator<Item = usize> {
    std::iter::from_fn(move || {
        if mask == 0 { return None; }
        let bit = mask.trailing_zeros();
        mask &= mask - 1;
        Some(bit as usize)
    })
}

impl Frequency {
    fn count(&mut self, mask: Mask) {
        for bit in bits(mask) { self.0[bit] += 1; }
    }

    fn weights(self) -> [u64; MAX_TERMS] {
        self.0.map(|count| (1 << 48) / count.max(1))
    }
}

fn score(weights: &[u64; MAX_TERMS], mask: Mask) -> u64 {
    bits(mask).map(|bit| weights[bit]).sum()
}

fn files<'a>(index: &'a Index, set: &RegexSet, limit: usize, deadline: Instant) -> (Vec<FileHit<'a>>, bool) {
    let repo = &index.repo;
    let mut freq = Frequency::default();
    let mut matches = Vec::new();
    let mut partial = false;
    for f in &repo.files {
        if Instant::now() >= deadline { partial = true; break; }
        if !repo.visible(f) { continue; }
        let mask = terms_in(set, &f.path);
        if mask != 0 {
            freq.count(mask);
            matches.push((mask, f));
        }
    }
    let weights = freq.weights();
    let ranked = matches.into_iter().map(|(mask, f)| {
        let hidden = hidden(repo, f.ordinal);
        let name = f.path.rsplit('/').next().unwrap_or(&f.path);
        (!hidden, score(&weights, mask), set.is_match(name), Reverse(f.path.len()), Reverse(f.ordinal))
    });
    (best(ranked, limit).into_iter().map(|(visible, _, _, _, Reverse(i))| FileHit { path: &repo.files[i].path, hidden: !visible }).collect(), partial)
}

fn symbols<'a>(index: &'a Index, set: &RegexSet, limit: usize, deadline: Instant) -> (Vec<SymbolHit<'a>>, bool) {
    let mut freq = Frequency::default();
    let mut matches = Vec::new();
    let mut partial = false;
    for (i, d) in index.symbols.0.iter().enumerate() {
        if Instant::now() >= deadline { partial = true; break; }
        let mask = terms_in(set, &d.key) | terms_in(set, &d.file);
        if mask != 0 {
            freq.count(mask);
            matches.push((mask, i));
        }
    }
    let weights = freq.weights();
    let ranked = matches.into_iter().map(|(mask, i)| (score(&weights, mask), Reverse(index.symbols.0[i].key.len()), Reverse(i)));
    (best(ranked, limit).into_iter().map(|(_, _, Reverse(i))| {
        let d = &index.symbols.0[i];
        SymbolHit { path: &d.file, origin: &d.contribution.origin, symbol: &d.contribution.files[&d.file].symbols[d.number] }
    }).collect(), partial)
}

fn ranges(patterns: &[Regex], mask: Mask, snippet: &str) -> Vec<[usize; 2]> {
    let mut found = Vec::new();
    for bit in bits(mask) {
        let mut start = 0;
        while let Some(m) = patterns[bit].find_at(snippet, start) {
            found.push([m.start(), m.end()]);
            start = m.start() + snippet[m.start()..].chars().next().expect("nonempty term").len_utf8();
        }
    }
    found.sort_unstable();
    let mut merged: Vec<[usize; 2]> = Vec::new();
    for [start, end] in found {
        if let Some(last) = merged.last_mut() && start < last[1] { last[1] = last[1].max(end); }
        else { merged.push([start, end]); }
    }
    let (mut bytes, mut units) = (0, 0);
    for range in &mut merged {
        for at in range {
            units += snippet[bytes..*at].encode_utf16().count();
            bytes = *at;
            *at = units;
        }
    }
    merged
}

fn content<'a>(index: &'a Index, set: &RegexSet, patterns: &[String], include_noise: bool, limit: usize, deadline: Instant) -> (Vec<TextHit<'a>>, bool) {
    let mut alternatives: Vec<_> = patterns.iter().map(String::as_str).collect();
    alternatives.sort_unstable_by_key(|term| Reverse(term.len()));
    let first = RegexBuilder::new(&alternatives.join("|")).case_insensitive(true).build().expect("bounded terms");
    let mut kept = vec![0; 1 << patterns.len()];
    let mut hits = Vec::new();
    let mut freq = Frequency::default();
    let mut count = 0;
    let repo = &index.repo;
    let mut scan = |path: &'a str, body: &str, excerpt: Option<&'a str>| {
        for (line, body) in body.lines().enumerate() {
            if Instant::now() >= deadline { return false; }
            let mask = terms_in(set, body);
            if mask == 0 { continue; }
            freq.count(mask);
            count += 1;
            if kept[mask as usize] == limit { continue; }
            kept[mask as usize] += 1;
            let m = first.find(body).expect("known matching term");
            let start = body[..m.start()].char_indices().rev().nth(31).map_or(0, |(i, _)| i);
            let end = body[m.end()..].char_indices().nth(72).map_or(body.len(), |(i, _)| m.end() + i);
            hits.push((mask, TextHit { path, line: line + 1, column: body[..m.start()].encode_utf16().count() + 1,
                snippet: body[start..end].to_owned(), ranges: Vec::new(), excerpt }));
        }
        true
    };
    let mut expired = false;
    'files: for f in &repo.files {
        if Instant::now() >= deadline { expired = true; break; }
        if (!include_noise && hidden(repo, f.ordinal)) || f.private_key || !repo.visible(f) { continue; }
        if f.size <= text::LIMIT && let Ok(body) = text::read(repo, f)
            && !scan(&f.path, &body, None) { expired = true; break; }
        for c in index.contributions.values() {
            if let Some(body) = c.files.get(&f.path).and_then(|f| f.text_excerpt.as_deref()) && repo.unchanged(f)
                && !scan(&f.path, body, Some(&c.origin.plugin_id)) { expired = true; break 'files; }
        }
    }
    let weights = freq.weights();
    let ranked = best(hits.iter().enumerate().map(|(i, (mask, _))| (score(&weights, *mask), Reverse(i))), limit);
    if ranked.is_empty() { return (Vec::new(), expired); }
    let highlight: Vec<_> = patterns.iter().map(|p| RegexBuilder::new(p).case_insensitive(true).build().expect("bounded term")).collect();
    let results = ranked.into_iter().map(|(_, Reverse(i))| {
        let (mask, hit) = &mut hits[i];
        TextHit { ranges: ranges(&highlight, *mask, &hit.snippet), snippet: std::mem::take(&mut hit.snippet), ..*hit }
    }).collect();
    (results, expired || count > limit)
}

pub fn search<'a>(index: &'a Index, query: &str, kind: Kind, include_noise: bool, limit: usize, deadline: Instant) -> Results<'a> {
    let mut results = Results::default();
    let limit = limit.min(MAX_HITS);
    let patterns: Vec<_> = split(query).iter().map(|term| regex::escape(term)).collect();
    if limit == 0 || patterns.is_empty() { return results; }
    let set = RegexSetBuilder::new(&patterns).case_insensitive(true).build().expect("bounded terms");
    if matches!(kind, Kind::All | Kind::Files) {
        let (hits, partial) = files(index, &set, limit, deadline);
        results.files = hits;
        results.partial |= partial;
    }
    if matches!(kind, Kind::All | Kind::Symbols) {
        let (hits, partial) = symbols(index, &set, limit, deadline);
        results.symbols = hits;
        results.partial |= partial;
    }
    if matches!(kind, Kind::All | Kind::Text) {
        let (hits, partial) = content(index, &set, &patterns, include_noise, limit, deadline);
        results.text = hits;
        results.partial |= partial;
    }
    results
}
