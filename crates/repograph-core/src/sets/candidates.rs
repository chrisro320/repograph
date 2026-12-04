use super::roles::{role_word, words};
use super::visual::{self, Cluster};
use crate::{
    api::*,
    paths::{below, name, parent, parents},
    scan::{FileEntry, Repo},
    thumbs::fingerprints::FingerprintIndex,
};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

fn numbered(word: &str) -> bool {
    let prefix = word.trim_end_matches(|c: char| c.is_ascii_digit());
    prefix.len() < word.len()
        && matches!(
            prefix,
            "" | "v"
                | "r"
                | "d"
                | "l"
                | "t"
                | "ver"
                | "rev"
                | "lv"
                | "lvl"
                | "level"
                | "tier"
                | "lod"
                | "view"
                | "cam"
                | "frame"
                | "stage"
        )
}
fn generic(w: &str) -> bool {
    role_word(w).is_some()
        || matches!(
            w,
            "a" | "b"
                | "c"
                | "art"
                | "lab"
                | "asset"
                | "assets"
                | "media"
                | "generated"
                | "output"
                | "outputs"
                | "model"
                | "models"
                | "image"
                | "images"
                | "img"
                | "video"
                | "audio"
                | "ui"
                | "icon"
                | "icons"
                | "file"
                | "files"
                | "item"
                | "items"
                | "src"
                | "source"
                | "sources"
                | "export"
                | "exports"
                | "blend"
                | "design"
                | "sheet"
                | "sheets"
                | "slice"
                | "slices"
                | "sprite"
                | "sprites"
                | "frames"
                | "views"
                | "view"
                | "angle"
                | "angles"
                | "front"
                | "back"
                | "rear"
                | "left"
                | "right"
                | "side"
                | "top"
                | "bottom"
                | "iso"
                | "isometric"
                | "closeup"
                | "perspective"
                | "profile"
                | "orthographic"
                | "v"
                | "ver"
                | "version"
                | "versions"
                | "rev"
                | "level"
                | "levels"
                | "tier"
                | "tiers"
                | "lod"
                | "frame"
                | "frameset"
                | "main"
                | "default"
                | "final"
                | "draft"
                | "test"
                | "tests"
                | "tmp"
                | "temp"
                | "original"
                | "result"
                | "results"
                | "before"
                | "after"
                | "large"
                | "small"
                | "hd"
                | "sd"
                | "png"
                | "jpg"
                | "jpeg"
                | "webp"
                | "glb"
                | "gltf"
                | "thumb"
                | "thumbnail"
                | "thumbnails"
        )
}
fn subject(stem: &str) -> String {
    let mut key = String::new();
    for w in words(stem) {
        let w = w.to_lowercase();
        if numbered(&w) {
            continue;
        }
        if generic(&w)
            || w.len() == 1
            || (w.len() >= 16 && w.bytes().all(|b| b.is_ascii_hexdigit()))
        {
            continue;
        }
        if !key.is_empty() {
            key.push(' ');
        }
        key.push_str(&w);
    }
    key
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
    // A corroborated subject folder is stronger than an exact stem; a lone shared word is weakest.
    strength: u8,
}
fn group(files: &[&FileEntry]) -> Vec<Cluster> {
    let stems: Vec<_> = files
        .iter()
        .map(|f| {
            let base = name(&f.path);
            subject(base.rsplit_once('.').map_or(base, |(s, _)| s))
        })
        .collect();
    let mut exact: HashMap<&str, Vec<usize>> = HashMap::new();
    let mut tokens: HashMap<&str, Word<'_>> = HashMap::new();
    let mut dirs: HashMap<&str, Vec<usize>> = HashMap::new();
    for (i, (stem, f)) in stems.iter().zip(files).enumerate() {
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
        let key = subject(name(dir));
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
        let generic_views = members.iter().all(|&n| stems[n].is_empty());
        let (anchor, strength) = if corroborated(exact_hits) || generic_views {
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
        // Parallel output lanes corroborate a particular edition, not every use of its name in the repo.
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
        bucket.paths.extend(members);
        bucket.strength = bucket.strength.max(if named_model { 6 } else { strength });
        // An uncommon name links the subject folder to its model or exported views elsewhere.
        if let Some(first) = first_word {
            bucket
                .paths
                .extend(first.files.iter().copied().filter(|&n| {
                    (anchor.contains(' ') || rare(first) || stems[n] == anchor)
                        && phrase(&stems[n], anchor)
                }));
        }
    }
    // Do not take transitive closure: a shared word in one ambiguous path must not join two subjects.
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
            clues.push(format!("相同主檔名（略過版本、等級與視角）：{key}"));
        }
        for d in b.folders {
            if b.paths
                .iter()
                .filter(|&&i| below(&files[i].path, d))
                .nth(1)
                .is_some()
            {
                clues.push(format!("主體資料夾：{d}"));
            }
        }
        if b.paths.iter().any(|&i| files[i].kind == FileKind::Model)
            && b.paths.iter().any(|&i| files[i].kind == FileKind::Image)
        {
            clues.push(format!("模型與同主體的圖像：{key}"));
        }
        if clues.is_empty()
            || b.paths
                .iter()
                .any(|&i| parent(&files[i].path) != parent(&files[b.paths[0]].path))
        {
            clues.push(format!("檔名或資料夾的共同字詞：{key}"));
        }
        for &i in &b.paths {
            used[i] = true;
        }
        let key = match scope {
            Some(s) => format!("{s}: {key}"),
            None => key,
        };
        output.push((key, b.paths, clues));
    }
    output
}

pub fn candidates<'a>(
    repo: &'a Repo,
    c: &CatalogFile,
    include_noise: bool,
    fingerprints: &FingerprintIndex,
) -> SetCandidateBatch<'a> {
    let owned = super::ownership(c);
    let files: Vec<_> = repo
        .files
        .iter()
        .filter(|f| {
            f.kind.media() && (include_noise || !f.noise) && !owned.contains_key(f.path.as_ref())
        })
        .collect();
    let mut groups = group(&files);
    visual::extend(&files, fingerprints, &mut groups);
    groups.sort_unstable_by(|a, b| a.0.cmp(&b.0));
    let items = groups
        .into_iter()
        .map(|(key, paths, clues)| SetCandidate {
            key,
            paths: paths.into_iter().map(|i| files[i].path.as_ref()).collect(),
            clues,
        })
        .collect();
    SetCandidateBatch {
        taxonomy: repo.settings.config.taxonomy.nodes(Scope::Assets),
        guide: repo.settings.guide.as_deref().unwrap_or(""),
        items,
    }
}
