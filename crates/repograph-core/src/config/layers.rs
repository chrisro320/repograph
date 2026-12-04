//! Merge on the declaration representation: omitted and explicitly empty lists differ.
use super::{Config, PackInfo, files::Files, packs, schema::check_glob_budget};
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
            | "references.patterns"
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
fn merge(path: &str, default: Option<&Value>, packs: &[&Value], project: Option<&Value>) -> Value {
    let inherited = || default.into_iter().chain(packs.iter().copied());
    let last = project
        .or_else(|| packs.last().copied())
        .or(default)
        .unwrap();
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
                // Packs can replace earlier packs, but not the leading project entries.
                if entry.index() >= project_len {
                    entry.insert_entry(item);
                }
            }
            Value::Array(entries.into_values().cloned().collect())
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
    // Validate declarations before merging: an override must not mask an invalid pack.
    ensure!(
        !["tools", "judge", "command"]
            .iter()
            .any(|key| table.contains_key(*key)),
        "project configs and packs cannot register executable tools; use ~/.config/repograph/tools.toml"
    );
    check_glob_budget(&table)?;
    let text = toml::to_string(&table)?;
    let c: Config = serde_ignored::deserialize(toml::de::Deserializer::new(&text), |key| {
        eprintln!("repograph: {}: unknown key {key} (ignored)", path.display())
    })?;
    c.validate_layer()?;
    let mut table = table;
    // Ignore unknown keys entirely (also when two layers assign incompatible types to one).
    table.retain(|k, _| {
        matches!(
            k,
            "project"
                | "scan"
                | "zones"
                | "references"
                | "cleanup"
                | "review"
                | "units"
                | "taxonomy"
                | "infer"
        )
    });
    Ok(Value::Table(table))
}
pub(super) fn load(files: &Files, path: &Path, text: &str) -> Result<(Config, Vec<PackInfo>)> {
    let mut project = text.parse::<Table>()?;
    let names: Vec<String> = project
        .remove("use")
        .map(Value::try_into)
        .transpose()
        .context("use")?
        .unwrap_or_default();
    let mut packs = Vec::new();
    let mut infos = Vec::new();
    let mut sources = Vec::new();
    for name in names.into_iter().collect::<IndexSet<_>>() {
        let (p, text) = packs::open(files, &name)?;
        let parse = || -> Result<_> {
            let mut t = text.parse::<Table>()?;
            ensure!(
                !t.contains_key("project") && !t.contains_key("use"),
                "a pack cannot set project or use"
            );
            let header_value = t.remove("pack").context("missing pack table")?;
            if let Some(meta) = header_value.as_table() {
                for key in meta
                    .keys()
                    .filter(|k| !matches!(k.as_str(), "name" | "label" | "description" | "detect"))
                {
                    eprintln!(
                        "repograph: {}: unknown key pack.{key} (ignored)",
                        p.display()
                    );
                }
            }
            let header: packs::Header = header_value.try_into().context("pack")?;
            ensure!(header.info.name == name, "pack.name must match {name:?}");
            Ok((layer(t, &p)?, header.info))
        };
        let (data, info) = parse().with_context(|| p.display().to_string())?;
        packs.push(data);
        infos.push(info);
        sources.push(p.display().to_string());
    }
    let project = layer(project, path)?;
    let defaults = Value::try_from(Config::default())?;
    let merged = merge(
        "",
        Some(&defaults),
        &packs.iter().collect::<Vec<_>>(),
        Some(&project),
    );
    check_glob_budget(merged.as_table().expect("merged config table"))?;
    let mut cfg: Config = merged.try_into()?;
    cfg.validate_links().with_context(|| {
        format!(
            "taxonomy in {}",
            sources
                .into_iter()
                .chain(std::iter::once(path.display().to_string()))
                .collect::<Vec<_>>()
                .join(", ")
        )
    })?;
    Ok((cfg, infos))
}
