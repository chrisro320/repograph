use crate::{
    api::{CatalogFile, FileKind, Node, Scope},
    error::invalid,
    index::Index,
    kinds::extension,
    paths::below,
    scan::ContentHash,
    sets,
};
use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Deserialize)]
pub struct RehomeInput {
    target: String,
    sources: Vec<String>,
    #[serde(default)]
    note: String,
}
#[derive(Serialize)]
pub struct RehomeOrder<'a> {
    pub target: &'a Node,
    note: &'a str,
    pub items: Vec<OrderItem<'a>>,
}
#[derive(Serialize)]
pub struct OrderItem<'a> {
    path: &'a str,
    sha256: ContentHash,
    current: Option<Current<'a>>,
}
#[derive(Serialize)]
struct Current<'a> {
    id: &'a str,
    label: &'a str,
}

pub fn order<'a>(
    index: &'a Index,
    c: &'a CatalogFile,
    input: &'a RehomeInput,
) -> Result<RehomeOrder<'a>> {
    let nodes: HashMap<_, _> = index
        .repo
        .settings
        .config
        .taxonomy
        .assets
        .iter()
        .map(|n| (n.id.as_str(), n))
        .collect();
    let target = *nodes
        .get(input.target.as_str())
        .ok_or_else(|| invalid("unknown target category"))?;
    if input.sources.is_empty()
        || input
            .sources
            .iter()
            .any(|s| s != "_none" && !nodes.contains_key(s.as_str()))
    {
        return Err(invalid("choose source asset categories (or _none)"));
    }
    let owners = sets::ownership(c);
    let items = index
        .repo
        .files
        .iter()
        .filter_map(|f| {
            if f.noise
                || f.kind != FileKind::Image
                || extension(&f.path).eq_ignore_ascii_case("svg")
                || owners.contains_key(f.path.as_ref())
            {
                return None;
            }
            let id = index.classification(c, f, Scope::Assets, None).category;
            input
                .sources
                .iter()
                .any(|s| id.map_or(s == "_none", |id| below(id, s)))
                .then(|| {
                    Ok(OrderItem {
                        path: &f.path,
                        sha256: index.repo.live_hash(&f.path)?,
                        current: id.map(|id| Current {
                            id,
                            label: nodes.get(id).map_or(id, |n| n.label.as_str()),
                        }),
                    })
                })
        })
        .collect::<Result<_>>()?; // The scan inventory is already sorted by path.
    Ok(RehomeOrder {
        target,
        note: &input.note,
        items,
    })
}
