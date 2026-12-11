use super::{Config, PackChoices, PackInfo, files::Files, packs, schema::check_glob_budget};
use anyhow::{Context, Result, ensure};
use indexmap::{IndexMap, IndexSet};
use std::path::Path;
use toml::{Table, Value};

fn keyed(path: &str) -> bool {
    matches!(
        path,
        "taxonomy.assets"
            | "taxonomy.docs"
            | "taxonomy.tags"
            | "units"
            | "families"
            | "references.patterns"
            | "structure.paths"
            | "modules.groups"
            | "modules.rules"
            | "sets.roles"
            | "review.fields"
    )
}
fn entries_by_id(layer: &Value) -> impl Iterator<Item = (&str, &Value)> {
    layer
        .as_array()
        .into_iter()
        .flatten()
        .map(|item| (item["id"].as_str().expect("validated id"), item))
}
fn merge(path: &str, default: Option<&Value>, packs: &[&Value], project: Option<&Value>, pack_two: bool) -> Value {
    let inherited = || default.into_iter().chain(packs.iter().copied());
    let last = project
        .or_else(|| packs.last().copied())
        .or(default)
        .unwrap();
    if path.starts_with("planning.") {
        return last.clone();
    }
    match last {
        Value::Table(_) => {
            let keys: IndexSet<_> = project
                .into_iter()
                .chain(inherited())
                .filter_map(Value::as_table)
                .flat_map(Table::keys)
                .collect();
            Value::Table(
                keys.into_iter()
                    .map(|key| {
                        let value = if path == "zones" {
                            inherited()
                                .chain(project)
                                .rev()
                                .find_map(|v| v.get(key))
                                .unwrap()
                                .clone()
                        } else {
                            let path = if path.is_empty() {
                                key.clone()
                            } else {
                                format!("{path}.{key}")
                            };
                            merge(
                                &path,
                                default.and_then(|v| v.get(key)),
                                &packs.iter().filter_map(|v| v.get(key)).collect::<Vec<_>>(),
                                project.and_then(|v| v.get(key)),
                                pack_two,
                            )
                        };
                        (key.clone(), value)
                    })
                    .collect(),
            )
        }
        Value::Array(_) if keyed(path) => {
            let mut entries: IndexMap<_, _> = project.into_iter().flat_map(entries_by_id).collect();
            let project_len = entries.len();
            for (id, item) in inherited().flat_map(entries_by_id) {
                let entry = entries.entry(id);
                if entry.index() >= project_len {
                    entry.insert_entry(item);
                }
            }
            Value::Array(entries.into_values().cloned().collect())
        }
        Value::Array(_) if pack_two && matches!(path, "references.roots" | "references.resolvers") => {
            let mut entries = Vec::new();
            for value in project.into_iter().chain(packs.iter().rev().copied()).chain(default)
                .filter_map(Value::as_array).flatten()
            {
                if !entries.contains(value) {
                    entries.push(value.clone());
                }
            }
            Value::Array(entries)
        }
        Value::Array(_) => {
            let mut dst = Vec::new();
            for v in project
                .or(default)
                .into_iter()
                .chain(packs.iter().copied())
                .filter_map(Value::as_array)
                .flatten()
            {
                if !dst.contains(&v) {
                    dst.push(v);
                }
            }
            Value::Array(dst.into_iter().cloned().collect())
        }
        _ => last.clone(),
    }
}
fn layer(table: Table, path: &Path) -> Result<Value> {
    ensure!(
        !["tools", "judge", "command"]
            .iter()
            .any(|key| table.contains_key(*key)),
        crate::tr!("config.layers.no_commands")
    );
    check_glob_budget(&table)?;
    let text = toml::to_string(&table)?;
    let c: Config = serde_ignored::deserialize(toml::de::Deserializer::new(&text), |key| {
        eprintln!("{}", crate::tr!("config.layers.unknown_key", path = path.display(), key = key))
    })?;
    c.validate_layer()?;
    let mut table = table;
    table.retain(|k, _| {
        matches!(
            k,
            "project"
                | "scan"
                | "zones"
                | "covers"
                | "sets"
                | "kinds"
                | "families"
                | "references"
                | "structure"
                | "modules"
                | "cleanup"
                | "review"
                | "units"
                | "classification"
                | "taxonomy"
                | "infer"
                | "planning"
        )
    });
    Ok(Value::Table(table))
}
struct PackLayer {
    data: Value,
    info: PackInfo,
    version: u32,
    path: std::path::PathBuf,
}
type PackLayers = IndexMap<String, PackLayer>;

pub(super) fn check_pack(text: &str, path: &Path, expected: Option<&str>) -> Result<(packs::Header, Value)> {
    let parse = || -> Result<_> {
        let mut table = text.parse::<Table>()?;
        ensure!(!table.contains_key("project") && !table.contains_key("use"),
            crate::tr!("config.layers.pack_project_fields"));
        let value = table.remove("pack").context(crate::tr!("config.layers.pack_header"))?;
        if let Some(meta) = value.as_table() {
            for key in meta.keys().filter(|k| !matches!(k.as_str(),
                "name" | "label" | "description" | "detect" | "pack_version" | "extends" | "recommended_plugins"))
            {
                eprintln!("{}", crate::tr!("config.layers.unknown_key", path = path.display(), key = format_args!("pack.{key}")));
            }
        }
        let header: packs::Header = value.try_into().context("pack")?;
        header.validate()?;
        ensure!(super::validate::slug(&header.info.name), crate::tr!("config.layers.pack_slug"));
        if let Some(name) = expected {
            ensure!(header.info.name == name, crate::tr!("config.layers.pack_filename", name = name));
        }
        Ok((header, layer(table, path)?))
    };
    parse().with_context(|| path.display().to_string())
}

fn include_pack(files: &Files, name: &str, chain: &mut IndexSet<String>, layers: &mut PackLayers) -> Result<()> {
    if layers.contains_key(name) { return Ok(()); }
    ensure!(chain.len() < 32 && chain.insert(name.to_owned()),
        crate::tr!("config.layers.pack_cycle", name = name));
    let found = packs::open(files, name)?;
    let (mut header, data) = check_pack(&found.text, &found.path, Some(name))?;
    header.info.source = found.source;
    header.info.path = found.path.clone();
    header.info.extends = header.extends;
    for parent in &header.info.extends { include_pack(files, parent, chain, layers)?; }
    chain.pop();
    layers.insert(header.info.name.clone(), PackLayer {
        data, info: header.info, version: header.pack_version, path: found.path,
    });
    Ok(())
}

pub(super) fn scan_key(table: &Table) -> Result<[u8; 32]> {
    use sha2::{Digest, Sha256};

    let mut digest = Sha256::new();
    let scan = table.iter().filter(|(key, _)| !matches!(key.as_str(), "taxonomy" | "modules"))
        .collect::<std::collections::BTreeMap<_, _>>();
    let guide = table.get("taxonomy").and_then(|taxonomy| taxonomy.get("guide"));
    serde_json::to_writer(&mut digest, &(scan, guide))?;
    Ok(digest.finalize().into())
}

pub(super) fn load(files: &Files, path: &Path, text: &str, choices: &PackChoices) -> Result<(Config, Vec<PackInfo>, Vec<String>, [u8; 32])> {
    let mut project = text.parse::<Table>()?;
    let used: Vec<String> = project
        .remove("use")
        .map(Value::try_into)
        .transpose()
        .context("use")?
        .unwrap_or_default();
    let mut names: Vec<&str> = used.iter().map(String::as_str).filter(|n| choices.get(*n) != Some(&false)).collect();
    for (name, on) in choices {
        if *on && !names.contains(&name.as_str()) && packs::locate(files, name)?.is_some() {
            names.push(name);
        }
    }
    let mut packs = PackLayers::new();
    let mut chain = IndexSet::new();
    for name in names { include_pack(files, name, &mut chain, &mut packs)?; }
    let project = layer(project, path)?;
    let default = Config::default();
    let planning = &default.planning;
    let mut defaults = Value::try_from(&default)?;
    let planning_values = defaults["planning"].as_table_mut().expect("planning table");
    for (key, value) in [
        ("label", &planning.label),
        ("used_in_hint_label", &planning.used_in_hint_label),
        ("used_in_hint_placeholder", &planning.used_in_hint_placeholder),
        ("prompt_brief_label", &planning.prompt_brief_label),
        ("prompt_brief_placeholder", &planning.prompt_brief_placeholder),
    ] {
        planning_values.insert(key.to_owned(), value.source_value());
    }
    let merged = merge(
        "",
        Some(&defaults),
        &packs.values().map(|p| &p.data).collect::<Vec<_>>(),
        Some(&project),
        packs.values().any(|p| p.version == 2),
    );
    let table = merged.as_table().expect("merged config table");
    check_glob_budget(table)?;
    let scan_key = scan_key(table)?;
    let mut cfg: Config = merged.try_into()?;
    let mut sources = std::collections::HashMap::new();
    for (name, pack) in &packs {
        if let Some(groups) = pack.data.get("modules").and_then(|m| m.get("groups")) {
            cfg.modules.pack_groups.extend(entries_by_id(groups).map(|(id, _)| id.to_owned()));
        }
        if let Some(rules) = pack.data.get("modules").and_then(|m| m.get("rules")) {
            for (id, _) in entries_by_id(rules) {
                cfg.modules.pack_rules.insert(id.to_owned());
                sources.insert(id, name);
            }
        }
    }
    if let Some(rules) = project.get("modules").and_then(|m| m.get("rules")) {
        for (id, _) in entries_by_id(rules) { sources.remove(id); }
    }
    for rule in &mut cfg.modules.rules {
        rule.source = sources.get(rule.id.as_str()).map_or_else(|| "project".into(), |n| format!("pack:{n}"));
        rule.resolve_label();
    }
    for group in &cfg.modules.groups {
        ensure!(!group.paths.is_empty() || cfg.modules.pack_groups.contains(&group.id), crate::tr!("config.layers.module_paths"));
    }
    cfg.modules.groups.retain(|g| !g.paths.is_empty());
    cfg.validate_links().with_context(|| {
        format!(
            "taxonomy in {}",
            packs.values().map(|p| p.path.display().to_string())
                .chain(std::iter::once(path.display().to_string()))
                .collect::<Vec<_>>()
                .join(", ")
        )
    })?;
    Ok((cfg, packs.into_values().map(|p| p.info).collect(), used, scan_key))
}
