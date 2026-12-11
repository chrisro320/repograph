use crate::{
    config::StructurePath,
    error::{DomainError, invalid, missing},
    kinds::extension,
    paths::{normalize, parent},
    scan::Repo,
    text::LIMIT as PREVIEW_LIMIT,
};
use anyhow::Result;
use globset::GlobBuilder;
use indexmap::IndexMap;
use serde::Serialize;
use serde_json::{Value as Json, value::RawValue};
use std::{borrow::Cow, sync::Arc};
use toml::Value as Toml;

const MAX_DEPTH: usize = 24;
const MAX_NODES: usize = 2048;
const MAX_GLOB_LINKS: usize = 32;
const MAX_GLOB_PROBES: usize = 100_000;
const MAX_PATH_BYTES: usize = 4096;
const GLOB_CHARS: [char; 4] = ['*', '?', '[', '{'];

#[derive(Debug, Serialize)]
pub struct StructureFile<'a> {
    pub path: &'a str,
    pub root: Option<StructureNode>,
    pub error: Option<String>,
    pub truncated: StructureTruncation,
}

#[derive(Debug, Default, Serialize)]
pub struct StructureTruncation {
    pub input: bool,
    pub depth: bool,
    pub nodes: bool,
    pub links: bool,
    pub parser: bool,
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum StructureNode {
    Object { count: usize, entries: Vec<StructureEntry> },
    Array { count: usize, items: Vec<Self> },
    String { value: String, paths: Vec<Arc<str>> },
    Number { value: String },
    Boolean { value: bool },
    Datetime { value: String },
    Null,
}

#[derive(Debug, Serialize)]
pub struct StructureEntry {
    pub key: String,
    pub value: StructureNode,
}

enum Format {
    Json,
    Toml,
    Yaml,
}

fn message(format: &str, detail: impl std::fmt::Display) -> String {
    let detail: String = detail.to_string().chars().take(240).collect();
    crate::tr!("structure.parse_error", format = format, detail = detail)
}

impl Format {
    fn parse<'a>(&self, text: &'a str, truncated: &mut StructureTruncation) -> Result<Input<'a>, String> {
        match self {
            Self::Json => serde_json::from_str(text)
                .map(Input::Json)
                .map_err(|e| message("JSON", e)),
            Self::Toml => text.parse::<toml::Table>()
                .map(|v| Input::Toml(Toml::Table(v)))
                .map_err(|e| message("TOML", e.message())),
            Self::Yaml => {
                let options = serde_saphyr::options! {
                    with_snippet: false,
                    non_finite_float_policy: serde_saphyr::NonFiniteFloatPolicy::AsString,
                    budget: serde_saphyr::budget! {
                        max_documents: 32,
                        max_depth: 96,
                        max_nodes: 132_000,
                        max_events: 262_144,
                        max_anchors: 256,
                        max_aliases: 2048,
                        max_recorded_anchor_bytes: PREVIEW_LIMIT as usize,
                        max_recorded_anchor_events: 16_384,
                        max_total_scalar_bytes: 2 * PREVIEW_LIMIT as usize,
                    },
                    alias_limits: serde_saphyr::alias_limits! {
                        max_replay_stack_depth: 8,
                        max_alias_expansions_per_anchor: 64,
                        max_total_replayed_events: 8192,
                    },
                };
                serde_saphyr::from_multiple_with_options::<Json>(text, options)
                    .map(|mut documents| Input::Yaml(match documents.len() {
                        0 => Json::Null,
                        1 => documents.pop().expect("single YAML document"),
                        _ => Json::Array(documents),
                    }))
                    .map_err(|e| {
                        truncated.parser = matches!(&e, serde_saphyr::Error::Budget { .. }
                            | serde_saphyr::Error::AliasReplayLimitExceeded { .. }
                            | serde_saphyr::Error::AliasExpansionLimitExceeded { .. }
                            | serde_saphyr::Error::AliasReplayStackDepthExceeded { .. });
                        message("YAML", e)
                    })
            }
        }
    }
}

pub fn preview<'a>(repo: &Repo, path: &'a str) -> Result<StructureFile<'a>> {
    let file = repo.file(path).ok_or_else(|| missing(path))?;
    let format = match extension(path).to_ascii_lowercase().as_str() {
        "json" => Format::Json,
        "toml" => Format::Toml,
        "yaml" | "yml" => Format::Yaml,
        _ => return Err(invalid(crate::tr!("structure.unsupported"))),
    };
    let bytes = repo.read_limited(file, PREVIEW_LIMIT + 1)?;
    let mut response = StructureFile { path, root: None, error: None, truncated: StructureTruncation::default() };
    if bytes.len() as u64 > PREVIEW_LIMIT {
        response.truncated.input = true;
        response.error = Some(crate::tr!("structure.too_large").into());
        return Ok(response);
    }
    let text = std::str::from_utf8(&bytes).map_err(|_| DomainError::Binary)?;
    if bytes.contains(&0) {
        return Err(DomainError::Binary.into());
    }
    match format.parse(text.trim_start_matches('\u{feff}'), &mut response.truncated) {
        Ok(input) => {
            let mut builder = Builder {
                repo,
                dir: parent(path),
                rules: repo.settings.config.structure.paths.iter().filter(|r| r.glob.is_match(path)).collect(),
                remaining: MAX_NODES,
                probes: MAX_GLOB_PROBES,
                truncated: &mut response.truncated,
            };
            match builder.node(input, None, 0) {
                Ok(root) => response.root = Some(root),
                Err(error) => response.error = Some(message("JSON", error)),
            }
        }
        Err(error) => response.error = Some(error),
    }
    Ok(response)
}

enum Input<'a> {
    Json(&'a RawValue),
    Yaml(Json),
    Toml(Toml),
}

struct Key<'a> {
    parent: Option<&'a Self>,
    name: Option<&'a str>,
}

fn key_matches(pattern: &str, mut path: Option<&Key<'_>>) -> bool {
    for part in pattern.rsplit('.') {
        let Some(key) = path else { return false };
        if part != "*" && key.name != Some(part) {
            return false;
        }
        path = key.parent;
    }
    path.is_none()
}

struct Builder<'a> {
    repo: &'a Repo,
    dir: &'a str,
    rules: Vec<&'a StructurePath>,
    remaining: usize,
    probes: usize,
    truncated: &'a mut StructureTruncation,
}

impl Builder<'_> {
    fn node(&mut self, input: Input<'_>, path: Option<&Key<'_>>, depth: usize) -> serde_json::Result<StructureNode> {
        self.remaining -= 1;
        use StructureNode as Node;
        Ok(match input {
            Input::Json(raw) => return self.json(raw, path, depth),
            Input::Yaml(Json::Object(v)) => return self.object(v.into_iter().map(|(k, v)| (k, Input::Yaml(v))), path, depth),
            Input::Toml(Toml::Table(v)) => return self.object(v.into_iter().map(|(k, v)| (k, Input::Toml(v))), path, depth),
            Input::Yaml(Json::Array(v)) => return self.array(v.into_iter().map(Input::Yaml), path, depth),
            Input::Toml(Toml::Array(v)) => return self.array(v.into_iter().map(Input::Toml), path, depth),
            Input::Yaml(Json::String(value)) | Input::Toml(Toml::String(value)) => {
                let paths = self.paths(&value, path);
                Node::String { value, paths }
            }
            Input::Yaml(Json::Bool(value)) | Input::Toml(Toml::Boolean(value)) => Node::Boolean { value },
            Input::Yaml(Json::Number(v)) => Node::Number { value: v.to_string() },
            Input::Toml(Toml::Integer(v)) => Node::Number { value: v.to_string() },
            Input::Toml(Toml::Float(v)) => Node::Number { value: v.to_string() },
            Input::Toml(Toml::Datetime(v)) => Node::Datetime { value: v.to_string() },
            Input::Yaml(Json::Null) => Node::Null,
        })
    }

    fn json(&mut self, raw: &RawValue, path: Option<&Key<'_>>, depth: usize) -> serde_json::Result<StructureNode> {
        use StructureNode as Node;
        let literal = raw.get();
        Ok(match literal.as_bytes()[0] {
            b'{' => {
                let fields: IndexMap<String, &RawValue> = serde_json::from_str(literal)?;
                return self.object(fields.into_iter().map(|(key, value)| (key, Input::Json(value))), path, depth);
            }
            b'[' => {
                let values: Vec<&RawValue> = serde_json::from_str(literal)?;
                return self.array(values.into_iter().map(Input::Json), path, depth);
            }
            b'"' => {
                let value: String = serde_json::from_str(literal)?;
                let paths = self.paths(&value, path);
                Node::String { value, paths }
            }
            b't' => Node::Boolean { value: true },
            b'f' => Node::Boolean { value: false },
            b'n' => Node::Null,
            _ => Node::Number { value: literal.to_owned() },
        })
    }

    fn children<T, U>(&mut self, source: impl ExactSizeIterator<Item = T>, depth: usize,
        mut visit: impl FnMut(&mut Self, T) -> serde_json::Result<U>) -> serde_json::Result<(usize, Vec<U>)> {
        let count = source.len();
        if count == 0 {
            return Ok((0, Vec::new()));
        }
        if depth == MAX_DEPTH {
            self.truncated.depth = true;
            return Ok((count, Vec::new()));
        }
        let mut children = Vec::new();
        for child in source {
            if self.remaining == 0 {
                self.truncated.nodes = true;
                break;
            }
            children.push(visit(self, child)?);
        }
        Ok((count, children))
    }

    fn object<'a>(&mut self, values: impl ExactSizeIterator<Item = (String, Input<'a>)>, path: Option<&Key<'_>>, depth: usize) -> serde_json::Result<StructureNode> {
        let (count, entries) = self.children(values, depth, |this, (key, value)| {
            let value = this.node(value, Some(&Key { parent: path, name: Some(&key) }), depth + 1)?;
            Ok(StructureEntry { key, value })
        })?;
        Ok(StructureNode::Object { count, entries })
    }

    fn array<'a>(&mut self, values: impl ExactSizeIterator<Item = Input<'a>>, path: Option<&Key<'_>>, depth: usize) -> serde_json::Result<StructureNode> {
        let key = Key { parent: path, name: None };
        let (count, items) = self.children(values, depth, |this, value| this.node(value, Some(&key), depth + 1))?;
        Ok(StructureNode::Array { count, items })
    }

    fn paths(&mut self, value: &str, key: Option<&Key<'_>>) -> Vec<Arc<str>> {
        if value.is_empty() || value.len() > MAX_PATH_BYTES || value.starts_with('/') || value.contains(['\\', '\0'])
            || (value.as_bytes().get(1) == Some(&b':') && value.as_bytes()[0].is_ascii_alphabetic()) {
            return Vec::new();
        }
        let rule = self.rules.iter().copied().find(|r| key_matches(&r.key, key));
        let mut bases = [Some(self.dir), (!self.dir.is_empty()).then_some("")];
        if let Some(base) = rule.and_then(|r| r.base.as_deref()) {
            bases = [Some(base), None];
        }
        for base in bases.into_iter().flatten() {
            if let Some(candidate) = join(base, value) {
                let target = self.repo.dirs.get_key_value(candidate.as_ref()).map(|(p, _)| p)
                    .or_else(|| (!value.ends_with('/')).then(|| self.repo.file(&candidate)).flatten().map(|f| &f.path));
                if let Some(target) = target {
                    return vec![target.clone()];
                }
            }
            if rule.is_some() && let Some(start) = value.find(GLOB_CHARS) {
                let links = self.expand(base, value, start);
                if !links.is_empty() || self.probes == 0 {
                    return links;
                }
            }
        }
        Vec::new()
    }

    fn expand(&mut self, base: &str, value: &str, start: usize) -> Vec<Arc<str>> {
        let split = value[..start].rfind('/').map_or(0, |i| i + 1);
        let (dir, pattern) = value.split_at(split);
        let Some(dir) = join(base, dir) else { return Vec::new() };
        let pattern = pattern.trim_end_matches('/');
        if pattern.split('/').any(|part| matches!(part, "" | "." | "..")) {
            return Vec::new();
        }
        let Ok(glob) = GlobBuilder::new(pattern).literal_separator(true).build() else { return Vec::new() };
        let glob = glob.compile_matcher();
        let prefix = if dir.is_empty() { String::new() } else { format!("{dir}/") };
        let repo = self.repo;
        let dirs = repo.dirs.range::<str, _>((std::ops::Bound::Included(prefix.as_str()), std::ops::Bound::Unbounded))
            .map(|(path, _)| path).take_while(|path| path.starts_with(&prefix));
        let first_file = repo.files.partition_point(|f| f.path.as_ref() < prefix.as_str());
        let files = repo.files[first_file..].iter().take_while(|f| f.path.starts_with(&prefix))
            .filter(|f| repo.visible(f)).map(|f| &f.path);
        let mut links = Vec::new();
        for path in dirs.chain(files.take(if value.ends_with('/') { 0 } else { usize::MAX })) {
            if self.probes == 0 {
                self.truncated.links = true;
                break;
            }
            self.probes -= 1;
            if path.len() > prefix.len() && glob.is_match(&path[prefix.len()..]) {
                if links.len() == MAX_GLOB_LINKS {
                    self.truncated.links = true;
                    break;
                }
                links.push(path.clone());
            }
        }
        links
    }
}

fn join<'a>(base: &str, path: &'a str) -> Option<Cow<'a, str>> {
    if base.is_empty() {
        normalize(path).ok()
    } else {
        let joined = format!("{base}/{path}");
        let clean = normalize(&joined).ok()?;
        Some(match clean { Cow::Borrowed(_) => Cow::Owned(joined), Cow::Owned(clean) => Cow::Owned(clean) })
    }
}
