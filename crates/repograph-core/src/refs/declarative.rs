use super::resolve::clean;
use crate::{api::RefKind, config::Resolver, kinds::extension, paths::{name, parent, parents}, scan::{FileEntry, Repo}};
use serde_json::Value;
use std::{collections::HashMap, path::Path, sync::Arc};

const MANIFEST_LIMIT: u64 = 1024 * 1024;

pub(super) struct Resolvers<'a>(Vec<Index<'a>>);

enum Index<'a> {
    Keys { pattern: &'a str, targets: HashMap<String, Option<Arc<str>>> },
    Paths { pattern: &'a str, templates: &'a [String] },
    Aliases { scopes: HashMap<&'a str, Vec<Alias>>, suffixes: &'a [String] },
}

struct Alias {
    prefix: String,
    suffix: Option<String>,
    targets: Vec<String>,
}

fn small_file(repo: &Repo, file: &FileEntry) -> Option<Vec<u8>> {
    if file.private_key || file.size > MANIFEST_LIMIT { return None; }
    repo.read_limited(file, MANIFEST_LIMIT + 1).ok().filter(|b| b.len() as u64 <= MANIFEST_LIMIT)
}

fn json(repo: &Repo, f: &FileEntry) -> Option<Value> {
    serde_json::from_slice(&small_file(repo, f)?).ok()
}

impl<'a> Resolvers<'a> {
    pub fn new(repo: &'a Repo) -> Self {
        let indexes = repo.settings.config.references.resolvers.iter().map(|rule| {
            let mut targets = HashMap::new();
            let mut insert = |key: &str, file: &FileEntry| {
                targets.entry(key.to_owned()).and_modify(|v: &mut Option<Arc<str>>| {
                    if v.as_ref() != Some(&file.path) { *v = None; }
                }).or_insert_with(|| Some(file.path.clone()));
            };
            let pattern = match rule {
                Resolver::SidecarKey { pattern, sidecar, key } => {
                    let suffix = &sidecar["{path}".len()..];
                    for f in &repo.files {
                        let Some(owner) = f.path.strip_suffix(suffix).and_then(|s| repo.file(s)) else { continue };
                        let Some(bytes) = small_file(repo, f) else { continue };
                        let Ok(text) = std::str::from_utf8(&bytes) else { continue };
                        for (k, v) in text.lines().filter_map(|line| line.split_once(':')) {
                            if k.trim() == key && !v.trim().is_empty() { insert(v.trim(), owner); }
                        }
                    }
                    pattern
                }
                Resolver::ManifestName { pattern, file, pointer } => {
                    for f in repo.files.iter().filter(|f| name(&f.path) == file) {
                        if let Some(doc) = json(repo, f) && let Some(key) = doc.pointer(pointer).and_then(Value::as_str) {
                            insert(key, f);
                        }
                    }
                    pattern
                }
                Resolver::FileStem { pattern, extension: ext } => {
                    for f in repo.files.iter().filter(|f| extension(&f.path).eq_ignore_ascii_case(ext)) {
                        if let Some(stem) = Path::new(f.path.as_ref()).file_stem().and_then(|s| s.to_str()) { insert(stem, f); }
                    }
                    pattern
                }
                Resolver::JsonAliases { file, pointer, base_pointer, suffixes } => {
                    let mut scopes = HashMap::new();
                    for f in repo.files.iter().filter(|f| name(&f.path) == file) {
                        let Some(doc) = json(repo, f) else { continue };
                        let Some(map) = doc.pointer(pointer).and_then(Value::as_object) else { continue };
                        let dir = parent(&f.path);
                        let base = base_pointer.as_ref().and_then(|p| doc.pointer(p)).and_then(Value::as_str).unwrap_or(".");
                        let Some(base) = clean(dir, base) else { continue };
                        let mut aliases = Vec::new();
                        for (key, values) in map {
                            let (prefix, suffix) = key.split_once('*').map_or((key.as_str(), None), |(p,s)| (p, Some(s.to_owned())));
                            let targets = values.as_array().into_iter().flatten().filter_map(Value::as_str)
                                .filter_map(|v| clean(&base, v)).collect();
                            aliases.push(Alias { prefix: prefix.to_owned(), suffix, targets });
                        }
                        aliases.sort_by_key(|a| (a.suffix.is_some(), std::cmp::Reverse(a.prefix.len())));
                        scopes.insert(dir, aliases);
                    }
                    return Index::Aliases { scopes, suffixes };
                }
            };
            Index::Keys { pattern, targets }
        }).chain(repo.settings.config.references.patterns.iter().filter(|p| !p.probes.is_empty())
            .map(|p| Index::Paths { pattern: &p.id, templates: &p.probes })).collect();
        Self(indexes)
    }

    pub fn target(&self, repo: &Repo, from: &str, token: &str, kind: &RefKind) -> Option<Arc<str>> {
        self.0.iter().find_map(|index| match index {
            Index::Keys { pattern, targets } if matches!(kind, RefKind::Pattern(p) if p.as_ref() == *pattern) => {
                targets.get(token).and_then(Clone::clone)
            }
            Index::Paths { pattern, templates } if matches!(kind, RefKind::Pattern(p) if p.as_ref() == *pattern) => {
                templates.iter().find_map(|template| {
                    let (base, template) = template.strip_prefix('/').map_or((parent(from), template.as_str()), |s| ("", s));
                    let candidate = clean(base, &template.replace("{path}", token))?;
                    repo.file(&candidate).map(|f| f.path.clone())
                })
            }
            Index::Aliases { scopes, suffixes } => {
                let scope = parents(from).find_map(|dir| scopes.get(dir))?;
                let (alias, capture) = scope.iter().find_map(|alias| {
                    let rest = token.strip_prefix(&alias.prefix)?;
                    let capture = match &alias.suffix {
                        Some(suffix) => rest.strip_suffix(suffix)?,
                        None if rest.is_empty() => "",
                        None => return None,
                    };
                    Some((alias, capture))
                })?;
                for template in &alias.targets {
                    let mut candidate = template.replacen('*', capture, 1);
                    let len = candidate.len();
                    for suffix in std::iter::once("").chain(suffixes.iter().map(String::as_str)) {
                        candidate.push_str(suffix);
                        if let Ok(p) = crate::paths::normalize(&candidate) && let Some(f) = repo.file(&p) {
                            return Some(f.path.clone());
                        }
                        candidate.truncate(len);
                    }
                }
                None
            }
            _ => None,
        })
    }
}
