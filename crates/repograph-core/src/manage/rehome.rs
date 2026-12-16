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
use std::{collections::HashMap, sync::Arc};

#[derive(Deserialize)]
pub struct RehomeInput {
    target: String,
    sources: Vec<String>,
    #[serde(default)]
    note: String,
}
pub struct RehomeOrder {
    pub target: Node,
    pub note: String,
    pub items: Vec<OrderItem>,
}
#[derive(Serialize)]
pub struct OrderItem {
    pub path: Arc<str>,
    pub sha256: ContentHash,
    current: Option<Current>,
}
#[derive(Serialize)]
struct Current {
    id: String,
    label: String,
}

pub fn order(
    index: &Index,
    c: &CatalogFile,
    input: &RehomeInput,
) -> Result<RehomeOrder> {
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
        .ok_or_else(|| invalid(crate::tr!("manage.target_category_missing")))?;
    if input.sources.is_empty()
        || input
            .sources
            .iter()
            .any(|s| s != "_none" && !nodes.contains_key(s.as_str()))
    {
        return Err(invalid(crate::tr!("manage.source_category_required")));
    }
    let owners = sets::ownership(c);
    let items = index
        .repo
        .files
        .iter()
        .filter_map(|f| {
            if f.noise
                || f.is_linked()
                || f.kind != FileKind::Image
                || extension(&f.path).eq_ignore_ascii_case("svg")
                || owners.contains_key(f.path.as_ref())
            {
                return None;
            }
            let id = index.classification(c, f, Scope::Assets, None).category;
            if id == Some(target.id.as_str()) { return None; }
            input
                .sources
                .iter()
                .any(|s| id.map_or(s == "_none", |id| below(id, s)))
                .then(|| {
                    Ok(OrderItem {
                        path: f.path.clone(),
                        sha256: index.repo.live_hash(&f.path)?,
                        current: id.map(|id| Current {
                            id: id.into(),
                            label: nodes.get(id).map_or(id, |n| n.label.get()).into(),
                        }),
                    })
                })
        })
        .collect::<Result<_>>()?;
    Ok(RehomeOrder {
        target: target.clone(),
        note: input.note.clone(),
        items,
    })
}
