use super::roles::{role_word, words};
use super::visual;
use crate::{
    api::*,
    config::SetRules,
    paths::{below, name, parent, parents},
    scan::{FileEntry, Repo},
    thumbs::fingerprints::FingerprintIndex,
};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

fn includes(words: &[String], word: &str) -> bool {
    words.iter().any(|w| w.eq_ignore_ascii_case(word))
}
fn numbered(policy: &SetRules, word: &str) -> bool {
    let prefix = word.trim_end_matches(|c: char| c.is_ascii_digit());
    prefix.len() < word.len() && (prefix.is_empty() || includes(&policy.numbered_prefixes, prefix))
}
fn generic(policy: &SetRules, word: &str) -> bool {
    role_word(policy, word).is_some() || includes(&policy.generic_words, word) || includes(&policy.tool_default_words, word)
}
fn has_tool_default_word(policy: &SetRules, text: &str) -> bool {
    words(text).any(|w| includes(&policy.tool_default_words, w))
}
fn file_stem(path: &str) -> &str {
    let base = name(path);
    base.rsplit_once('.').map_or(base, |(s, _)| s)
}
fn parse_digits(bytes: &[u8]) -> Option<u32> {
    let mut n = 0u32;
    for &b in bytes {
        if !b.is_ascii_digit() {
            return None;
        }
        n = n * 10 + u32::from(b - b'0');
    }
    Some(n)
}
fn has_date_stamp(stem: &str) -> bool {
    let bytes = stem.as_bytes();
    let valid_ymd = |y: u32, m: u32, d: u32| (2000..=2099).contains(&y) && (1..=12).contains(&m) && (1..=31).contains(&d);
    let is_sep = |b: u8| matches!(b, b'-' | b'_' | b'.' | b' ');
    for i in 0..bytes.len() {
        if i > 0 && bytes[i - 1].is_ascii_digit() {
            continue;
        }
        if i + 10 <= bytes.len()
            && (i + 10 == bytes.len() || !bytes[i + 10].is_ascii_digit())
            && is_sep(bytes[i + 4])
            && bytes[i + 7] == bytes[i + 4]
            && let (Some(y), Some(m), Some(d)) = (
                parse_digits(&bytes[i..i + 4]),
                parse_digits(&bytes[i + 5..i + 7]),
                parse_digits(&bytes[i + 8..i + 10]),
            )
            && valid_ymd(y, m, d)
        {
            return true;
        }
        if i + 8 <= bytes.len()
            && (i + 8 == bytes.len() || !bytes[i + 8].is_ascii_digit())
            && let (Some(y), Some(m), Some(d)) = (
                parse_digits(&bytes[i..i + 4]),
                parse_digits(&bytes[i + 4..i + 6]),
                parse_digits(&bytes[i + 6..i + 8]),
            )
            && valid_ymd(y, m, d)
        {
            return true;
        }
    }
    false
}
fn subject_word(policy: &SetRules, w: &str) -> bool {
    !(w.len() <= 1 || numbered(policy, w) || w.len() >= 16 && w.bytes().all(|b| b.is_ascii_hexdigit()) || generic(policy, w))
}
fn subject(policy: &SetRules, stem: &str) -> String {
    let mut key = String::new();
    for w in words(stem).filter(|w| subject_word(policy, w)) {
        if !key.is_empty() { key.push(' '); }
        key.extend(w.chars().flat_map(char::to_lowercase));
    }
    key
}
pub(crate) fn grouping_key_changes(before: &SetRules, after: &SetRules, path: &str) -> bool {
    let stem = path.rsplit_once('.').map_or(path, |(p, _)| p);
    words(stem).any(|w| subject_word(before, w) != subject_word(after, w))
}
fn untitled_leaf_evidence(untitled: usize, dated: usize, total: usize) -> bool {
    (untitled >= 2 && untitled * 2 >= total)
        || (untitled >= 1 && dated >= 1 && (untitled + dated) * 2 >= total)
}
fn all_structural_subdirs<'a>(policy: &SetRules, dir: &str, paths: impl Iterator<Item = &'a str>) -> bool {
    for p in paths {
        let p_dir = parent(p);
        if p_dir == dir {
            continue;
        }
        let rel = p_dir
            .strip_prefix(dir)
            .and_then(|rest| rest.strip_prefix('/'))
            .unwrap_or("");
        if rel.split('/').any(|seg| {
            let mut parts = words(seg).peekable();
            parts.peek().is_none() || parts.any(|w| subject_word(policy, w) || numbered(policy, w) || includes(&policy.tool_default_words, w))
        }) {
            return false;
        }
    }
    true
}
pub(super) fn is_subject_folder(repo: &Repo, dir: &str) -> bool {
    let policy = &repo.settings.config.sets;
    if dir.is_empty() {
        return false;
    }
    let key = subject(policy, name(dir));
    if key.is_empty() {
        return false;
    }
    let mut members = Vec::new();
    let mut has_sub_media = false;
    for f in &repo.files {
        if f.noise || !f.kind.media() || !below(&f.path, dir) {
            continue;
        }
        if parent(&f.path) != dir {
            has_sub_media = true;
        }
        members.push(f);
    }
    if members.len() < 2 {
        return false;
    }
    let stems: Vec<_> = members.iter().map(|f| subject(policy, file_stem(&f.path))).collect();
    let dated_flags: Vec<bool> = members
        .iter()
        .map(|f| has_date_stamp(file_stem(&f.path)))
        .collect();
    let exact_hits = stems.iter().filter(|s| phrase(s, &key)).count();
    let untitled = stems
        .iter()
        .zip(&dated_flags)
        .filter(|(s, d)| s.is_empty() && !**d)
        .count();
    let non_empty = stems.iter().filter(|s| !s.is_empty()).count();
    let corroborated = exact_hits != 0
        && (exact_hits * 12 >= members.len() || non_empty <= exact_hits * 2);
    let is_leaf = !has_sub_media;
    let any_tool_default = members
        .iter()
        .any(|f| has_tool_default_word(policy, file_stem(&f.path)));
    let generic_views = untitled == members.len()
        && (is_leaf
            || (!any_tool_default
                && all_structural_subdirs(policy, dir, members.iter().map(|f| f.path.as_ref()))));
    if corroborated || generic_views {
        return true;
    }
    if !is_leaf {
        return false;
    }
    let dated = dated_flags.iter().filter(|&&d| d).count();
    untitled_leaf_evidence(untitled, dated, members.len())
}
fn phrase(stem: &str, key: &str) -> bool {
    stem.match_indices(key).any(|(i, s)| {
        (i == 0 || stem.as_bytes()[i - 1] == b' ')
            && (i + s.len() == stem.len() || stem.as_bytes()[i + s.len()] == b' ')
    })
}
#[derive(Default)]
struct Word<'a> {
    files: Vec<usize>,
    stems: HashSet<&'a str>,
}
#[derive(Default)]
struct Bucket<'a> {
    paths: Vec<usize>,
    folders: BTreeSet<&'a str>,
    strength: u8,
    untitled_evidence: Option<(usize, usize, usize)>,
}
#[derive(Clone, Debug, serde::Deserialize, serde::Serialize)]
pub(super) struct Clue {
    pub key: String,
    pub args: Vec<(String, String)>,
}

impl Clue {
    pub fn new(key: &str, args: &[(&str, String)]) -> Self {
        Self { key: key.into(), args: args.iter().map(|(name, value)| ((*name).into(), value.clone())).collect() }
    }

    pub fn render_in(&self, locale: crate::i18n::Locale) -> String {
        let args: Vec<_> = self.args.iter().map(|(name, value)| (name.as_str(), value.clone())).collect();
        crate::i18n::text_in(locale, &self.key, &args)
    }
}

pub(super) struct Cluster<'a> {
    pub key: String,
    pub paths: Vec<usize>,
    pub clues: Vec<Clue>,
    pub folder: Option<&'a str>,
}

fn group<'a>(policy: &SetRules, files: &[&'a FileEntry], repo_children: &HashSet<&str>, folders_only: bool) -> Vec<Cluster<'a>> {
    let stems: Vec<_> = files
        .iter()
        .map(|f| subject(policy, file_stem(&f.path)))
        .collect();
    let dated: Vec<bool> = files
        .iter()
        .map(|f| has_date_stamp(file_stem(&f.path)))
        .collect();
    let mut exact: HashMap<&str, Vec<usize>> = HashMap::new();
    let mut tokens: HashMap<&str, Word<'_>> = HashMap::new();
    let mut dirs: HashMap<&str, Vec<usize>> = HashMap::new();
    for (i, (stem, f)) in stems.iter().zip(files).enumerate() {
        if folders_only {
            dirs.entry(parent(&f.path)).or_default().push(i);
            continue;
        }
        if !stem.is_empty() {
            exact.entry(stem).or_default().push(i);
            for token in stem.split_whitespace() {
                let word = tokens.entry(token).or_default();
                if word.files.last() != Some(&i) {
                    word.files.push(i);
                }
                word.stems.insert(stem);
            }
        }
        for dir in parents(&f.path).take_while(|p| !p.is_empty()) {
            dirs.entry(dir).or_default().push(i);
        }
    }
    let rare = |w: &Word<'_>| w.stems.len() <= 6 || w.files.len() <= (files.len() / 40).max(8);
    let mut buckets: BTreeMap<(String, Option<&str>), Bucket<'_>> = BTreeMap::new();
    for (stem, matches) in &exact {
        if matches.len() >= 2 {
            buckets.insert(
                ((*stem).into(), None),
                Bucket {
                    paths: matches.clone(),
                    strength: 2,
                    ..Bucket::default()
                },
            );
        }
    }
    for (token, word) in &tokens {
        if token.len() >= 3
            && (2..=6).contains(&word.stems.len())
            && word
                .files
                .iter()
                .any(|&i| parent(&files[i].path) != parent(&files[word.files[0]].path))
        {
            let b = buckets.entry(((*token).into(), None)).or_default();
            b.paths.extend(&word.files);
            b.strength = b.strength.max(1);
        }
    }
    let mut children = HashMap::<&str, usize>::new();
    for d in dirs.keys() {
        *children.entry(parent(d)).or_default() += 1;
    }
    for (dir, members) in dirs {
        let key = subject(policy, name(dir));
        if key.is_empty() || members.len() < 2 {
            continue;
        }
        let hits = |key: &str| members.iter().filter(|&&n| phrase(&stems[n], key)).count();
        let corroborated = |n: usize| {
            n != 0
                && (n * 12 >= members.len()
                    || members.iter().filter(|&&i| !stems[i].is_empty()).count() <= n * 2)
        };
        let exact_hits = hits(&key);
        let untitled = members
            .iter()
            .filter(|&&n| stems[n].is_empty() && !dated[n])
            .count();
        let dated_count = members.iter().filter(|&&n| dated[n]).count();
        let is_leaf = !repo_children.contains(dir);
        let default_majority = is_leaf && members.iter().filter(|&&n| {
            stems[n].is_empty() && !dated[n] && has_tool_default_word(policy, file_stem(&files[n].path))
        }).count() * 2 > members.len();
        if folders_only {
            if default_majority {
                buckets.insert((key, Some(dir)), Bucket {
                    untitled_evidence: Some((untitled, dated_count, members.len())),
                    folders: BTreeSet::from([dir]),
                    paths: members,
                    strength: 4,
                });
            }
            continue;
        }
        let any_tool_default = members
            .iter()
            .any(|&n| has_tool_default_word(policy, file_stem(&files[n].path)));
        let generic_views = untitled == members.len()
            && (is_leaf
                || (!any_tool_default
                    && all_structural_subdirs(policy, dir, members.iter().map(|&n| files[n].path.as_ref()))));
        let untitled_leaf =
            is_leaf && !generic_views && untitled_leaf_evidence(untitled, dated_count, members.len());
        let (anchor, strength) = if corroborated(exact_hits) || generic_views || untitled_leaf {
            (key.as_str(), 4)
        } else if let Some((anchor, _)) = key
            .split_whitespace()
            .filter(|w| w.len() >= 3 && tokens.get(*w).is_some_and(&rare))
            .map(|word| (word, hits(word)))
            .filter(|(_, n)| corroborated(*n))
            .max_by_key(|&(word, n)| (n, word.len()))
        {
            (anchor, 3)
        } else {
            continue;
        };
        let named_model = members
            .iter()
            .any(|&n| files[n].kind == FileKind::Model && stems[n] == anchor)
            && members.iter().any(|&n| files[n].kind == FileKind::Image);
        let first_word = anchor.split_whitespace().next().and_then(|w| tokens.get(w));
        let lane = parent(dir);
        let scope = parent(lane);
        if strength == 4
            && !scope.is_empty()
            && children.get(lane).is_some_and(|n| *n >= 2)
            && let Some(word) = first_word
        {
            let related = word.files.iter().copied().filter(|&i| {
                below(&files[i].path, scope)
                    && !below(&files[i].path, lane)
                    && phrase(&stems[i], anchor)
            });
            let mut lanes = related.clone().filter_map(|i| {
                files[i].path[scope.len() + 1..]
                    .split_once('/')
                    .map(|(lane, _)| lane)
            });
            if let Some(first) = lanes.next()
                && lanes.any(|other| other != first)
            {
                let local = buckets.entry((anchor.to_owned(), Some(scope))).or_default();
                local.folders.insert(dir);
                local.paths.extend(&members);
                local.paths.extend(related);
                local.strength = 7;
            }
        }
        let bucket = buckets.entry((anchor.to_owned(), None)).or_default();
        bucket.folders.insert(dir);
        bucket.paths.extend(&members);
        bucket.strength = bucket.strength.max(if named_model { 6 } else { strength });
        if default_majority || (untitled_leaf && !corroborated(exact_hits)) {
            bucket.untitled_evidence = Some((untitled, dated_count, members.len()));
        }
        if let Some(first) = first_word {
            bucket
                .paths
                .extend(first.files.iter().copied().filter(|&n| {
                    (anchor.contains(' ') || rare(first) || stems[n] == anchor)
                        && phrase(&stems[n], anchor)
                }));
        }
    }
    let mut ranked: Vec<_> = buckets.into_iter().collect();
    ranked.sort_unstable_by(|(ka, a), (kb, b)| {
        b.strength
            .cmp(&a.strength)
            .then_with(|| {
                kb.0.split_whitespace()
                    .count()
                    .cmp(&ka.0.split_whitespace().count())
            })
            .then_with(|| ka.cmp(kb))
    });
    let mut used = vec![false; files.len()];
    let mut output = Vec::new();
    for ((key, scope), mut b) in ranked {
        if folders_only && b.folders.is_empty() {
            continue;
        }
        b.paths.sort_unstable();
        b.paths.dedup();
        b.paths.retain(|&i| !used[i]);
        if b.paths.len() < 2 {
            continue;
        }
        let mut clues = Vec::new();
        if b.paths
            .iter()
            .filter(|&&i| stems[i] == key)
            .nth(1)
            .is_some()
        {
            clues.push(Clue::new("sets.clue_same_stem", &[("key", key.clone())]));
        }
        let mut folder = None;
        for d in b.folders {
            if b.paths
                .iter()
                .filter(|&&i| below(&files[i].path, d))
                .nth(1)
                .is_some()
            {
                folder.get_or_insert(d);
                clues.push(Clue::new("sets.clue_subject_folder", &[("folder", d.to_owned())]));
            }
        }
        if let Some((untitled, dated_count, total)) = b.untitled_evidence {
            if dated_count > 0 {
                clues.push(Clue::new("sets.clue_untitled_dated", &[("untitled", untitled.to_string()), ("total", total.to_string()), ("dated_count", dated_count.to_string())]));
            } else {
                clues.push(Clue::new("sets.clue_untitled", &[("untitled", untitled.to_string()), ("total", total.to_string())]));
            }
        }
        if b.paths.iter().any(|&i| files[i].kind == FileKind::Model)
            && b.paths.iter().any(|&i| files[i].kind == FileKind::Image)
        {
            clues.push(Clue::new("sets.clue_model_image", &[("key", key.clone())]));
        }
        if clues.is_empty()
            || b.paths
                .iter()
                .any(|&i| parent(&files[i].path) != parent(&files[b.paths[0]].path))
        {
            clues.push(Clue::new("sets.clue_common_words", &[("key", key.clone())]));
        }
        for &i in &b.paths {
            used[i] = true;
        }
        let key = match scope {
            Some(s) => format!("{s}: {key}"),
            None => key,
        };
        if !folders_only || folder.is_some() {
            output.push(Cluster { key, paths: b.paths, clues, folder });
        }
    }
    output
}

pub(super) fn structural<'a>(
    repo: &'a Repo,
    c: &CatalogFile,
    include_noise: bool,
    folders_only: bool,
    directories: Option<&HashSet<&str>>,
) -> (Vec<&'a FileEntry>, Vec<Cluster<'a>>) {
    if folders_only && repo.settings.config.sets.tool_default_words.is_empty() {
        return (Vec::new(), Vec::new());
    }
    let owned = super::ownership(c);
    let mut repo_children = HashSet::new();
    let mut files = Vec::new();
    for f in &repo.files {
        if !f.kind.media() || (!include_noise && f.noise) {
            continue;
        }
        for dir in parents(&f.path).take_while(|p| !p.is_empty()) {
            if !repo_children.insert(parent(dir)) {
                break;
            }
        }
        if directories.is_none_or(|dirs| dirs.contains(parent(&f.path))) && !owned.contains_key(f.path.as_ref()) {
            files.push(f);
        }
    }
    let groups = group(&repo.settings.config.sets, &files, &repo_children, folders_only);
    (files, groups)
}

pub fn candidates<'a>(
    repo: &'a Repo,
    c: &CatalogFile,
    include_noise: bool,
    fingerprints: &FingerprintIndex,
) -> SetCandidateBatch<'a> {
    let (files, mut groups) = structural(repo, c, include_noise, false, None);
    visual::extend(&files, fingerprints, &mut groups);
    groups.sort_unstable_by(|a, b| a.key.cmp(&b.key));
    let items = groups
        .into_iter()
        .map(|g| SetCandidate {
            key: g.key,
            paths: g.paths.into_iter().map(|i| files[i].path.as_ref()).collect(),
            clues: g.clues.iter().map(|clue| clue.render_in(crate::i18n::current())).collect(),
        })
        .collect();
    SetCandidateBatch {
        taxonomy: repo.settings.config.taxonomy.nodes(Scope::Assets),
        guide: repo.settings.guide.as_deref().unwrap_or(""),
        items,
    }
}
