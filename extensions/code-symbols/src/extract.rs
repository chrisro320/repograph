use crate::{imports::{Imports, Edge}, languages::Grammar};
use rustix::fs::{Mode, OFlags, openat};
use serde::Serialize;
use serde_json::value::{RawValue, to_raw_value};
use std::{collections::HashMap, fs::File, io::Read, path::Path};
use tree_sitter_tags::{TagsConfiguration, TagsContext};

const SIZE: u64 = 2 << 20;
const ITEM_LIMIT: usize = 246 << 10;

pub fn valid_path(path: &str) -> bool {
    !path.contains('\\') && !path.chars().any(char::is_control) && path.split('/').all(|s| !matches!(s, "" | "." | ".."))
}

pub(crate) fn open(root: &File, path: &str) -> Option<File> {
    if !valid_path(path) { return None; }
    let mut parent = None;
    let mut parts = path.split('/').peekable();
    while let Some(part) = parts.next() {
        let directory = parts.peek().is_some();
        let mut flags = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC | OFlags::NOCTTY;
        if directory { flags |= OFlags::DIRECTORY; }
        let file = File::from(openat(parent.as_ref().unwrap_or(root), part, flags, Mode::empty()).ok()?);
        if directory { parent = Some(file); continue; }
        return Some(file);
    }
    None
}

pub(crate) fn source(root: &File, path: &str) -> Option<String> {
    let file = open(root, path)?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() > SIZE { return None; }
    let mut text = String::with_capacity(meta.len() as usize);
    file.take(SIZE + 1).read_to_string(&mut text).ok()?;
    (text.len() <= SIZE as usize).then_some(text)
}

#[derive(Serialize)]
struct Symbol<'a> { name: &'a str, kind: &'a str, line: usize, #[serde(skip_serializing_if = "Option::is_none")] scope: Option<&'a str> }
struct Container<'a> { end: usize, name: &'a str, kind: &'a str }
#[derive(Serialize)]
struct Item<'a> {
    path: &'a str, facets: serde_json::Map<String, serde_json::Value>, symbols: Vec<Symbol<'a>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    refs: Vec<Edge>,
}

#[derive(Default)]
pub struct Engine { configs: HashMap<Grammar, TagsConfiguration>, context: TagsContext, imports: Imports }

impl Engine {
    pub fn file(&mut self, root: &File, path: &str) -> Option<Box<RawValue>> {
        if !valid_path(path) { return None; }
        let lang = Grammar::for_ext(&Path::new(path).extension()?.to_str()?.to_ascii_lowercase())?;
        let text = source(root, path)?;
        let config = self.configs.entry(lang).or_insert_with(|| lang.config());
        let (tags, broken) = self.context.generate_tags(config, text.as_bytes(), None).ok()?;
        if broken { return None; }
        let mut symbols = Vec::new();
        let mut parents: Vec<Container> = Vec::new();
        let mut bytes = path.len();
        let mut definitions = Vec::new();
        for tag in tags {
            let tag = tag.ok()?;
            if tag.is_definition {
                let kind = config.syntax_type_name(tag.syntax_type_id);
                definitions.push((tag.name_range.start, tag.name_range.end, kind, tag.range.end, tag.span.start.row + 1));
            }
        }
        definitions.sort_by_key(|&(start, end, kind, _, _)| (start, end, match kind {
            "local" => 0, "receiver" | "struct" | "enum" | "trait" | "function" => 1,
            "type" | "class" | "property" | "field" => 3, _ => 2,
        }));
        definitions.dedup_by_key(|tag| (tag.0, tag.1));
        for (start, finish, raw, end, line) in definitions {
            if raw == "local" { continue; }
            let name = &text[start..finish];
            let name = if lang == Grammar::Xml { name.trim_matches(['\'', '"']).trim_start_matches("@+id/") } else { name };
            if name.trim().is_empty() { continue; }
            while parents.last().is_some_and(|p| p.end <= start) { parents.pop(); }
            let parent = parents.last();
            let member = parent.is_some_and(|p| matches!(p.kind, "class" | "struct" | "union" | "interface" | "trait" | "enum" | "receiver"));
            let local = parent.is_some_and(|p| matches!(p.kind, "function" | "method"));
            let kind = match raw {
                "field" | "property" | "const" | "constant" | "static" if local => continue,
                "fileclass" => "class", "filemodule" => "module", "filenamespace" => "namespace",
                "property" if member => "field", "property" => "static", "constant" => "const",
                "function" if member => "method", other => other,
            };
            if kind != "receiver" {
                let symbol = Symbol { name, kind, line, scope: parent.map(|p| p.name) };
                bytes += 30 + name.len() + kind.len() + symbol.scope.map_or(0, str::len);
                if bytes > ITEM_LIMIT { return None; }
                symbols.push(symbol);
            }
            if matches!(kind, "receiver" | "class" | "enum" | "interface" | "struct" | "trait" | "union" | "namespace" | "module" | "method" | "function" | "element" | "selector") {
                parents.push(Container { end: if raw.starts_with("file") { text.len() } else { end }, name, kind });
            }
        }
        let refs = self.imports.collect(root, lang, &mut self.context.parser, path, &text)?;
        let item = to_raw_value(&Item { path, facets: Default::default(), symbols, refs }).ok()?;
        (item.get().len() <= ITEM_LIMIT).then_some(item)
    }
}
