use crate::{
    drift::{DriftFinding, DriftReport},
    graph::{ImpactHop, ModuleGraph, ModuleKind, ModuleNode, Partition},
    paths::normalize,
};
use serde::{Deserialize, Serialize};

pub const MAX_FOCUS: usize = 4;
const POINTERS: usize = 40;

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Focus {
    Impact { path: String },
    Module { id: String },
    Rule { id: String },
    Drift { path: String },
}

#[derive(Debug, Serialize)]
pub struct Pointer {
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<usize>,
    pub note: String,
}

#[derive(Debug, Serialize)]
pub struct FocusView {
    pub kind: &'static str,
    pub title: String,
    pub pointers: Vec<Pointer>,
    pub total: usize,
}

impl FocusView {
    fn new(kind: &'static str, title: String, mut pointers: Vec<Pointer>) -> Self {
        let total = pointers.len();
        pointers.truncate(POINTERS);
        Self { kind, title, pointers, total }
    }
}

fn place(kind: ModuleKind, label: &str) -> String {
    let dir = if matches!(label, "" | ".") { crate::tr!("context.root") } else { label.to_owned() };
    match kind {
        ModuleKind::Loose => crate::tr!("context.loose_files", dir = dir),
        ModuleKind::Rest => crate::tr!("context.other_folders", dir = dir),
        ModuleKind::Dir | ModuleKind::Group => label.to_owned(),
    }
}

fn impact(partition: &Partition, path: &str) -> Option<FocusView> {
    let impact = partition.impact(path, false).ok()?;
    let hop = |hop: &ImpactHop, second: bool| -> Vec<Pointer> {
        hop.groups.iter().flat_map(|g| g.items.iter().map(move |i| Pointer {
            path: i.path.to_string(),
            line: i.lines.first().map(|l| l.line),
            note: match (second, i.via.first()) {
                (true, Some(via)) => crate::tr!("context.second_via", via = via),
                (true, None) => crate::tr!("context.second_place", place = place(g.kind, &g.label)),
                (false, _) => crate::tr!("context.direct_place", place = place(g.kind, &g.label)),
            },
        })).collect()
    };
    let mut pointers = hop(&impact.direct, false);
    pointers.extend(hop(&impact.second, true));
    let mut view = FocusView::new("impact", crate::tr!("context.impact_title", path = impact.path), pointers);
    view.total = impact.direct.files + impact.second.files;
    Some(view)
}

fn locate(partition: &Partition, id: &str) -> Option<(ModuleGraph, usize)> {
    let top = partition.modules(None, false).ok()?;
    if let Some(n) = top.nodes.iter().position(|n| n.id == id) {
        return Some((top, n));
    }
    top.nodes.iter().filter(|n| n.drill).find_map(|parent| {
        let inside = partition.modules(Some(&parent.id), false).ok()?;
        let n = inside.nodes.iter().position(|n| n.id == id && !n.context)?;
        Some((inside, n))
    })
}

fn module(partition: &Partition, id: &str) -> Option<FocusView> {
    let (graph, at) = locate(partition, id)?;
    let node = &graph.nodes[at];
    let other = |id: &str| graph.nodes.iter().find(|n| n.id == id);
    let name = |n: &ModuleNode| place(n.kind, &n.label);
    let mut pointers: Vec<Pointer> = node.paths.iter().map(|p| Pointer { path: p.clone(), line: None, note: crate::tr!("context.module_scope").into() }).collect();
    for e in graph.edges.iter().filter(|e| e.from == node.id || e.to == node.id) {
        let outward = e.from == node.id;
        let Some(peer) = other(if outward { &e.to } else { &e.from }) else { continue };
        let Some(path) = peer.paths.first() else { continue };
        let note = if outward { crate::tr!("context.outward", name = name(peer), count = e.refs) } else { crate::tr!("context.inward", name = name(peer), count = e.refs) };
        pointers.push(Pointer { path: path.clone(), line: None, note });
    }
    pointers.extend(graph.violations.items.iter().filter(|v| v.from_module == node.id || v.to_module == node.id).map(|v| Pointer {
        path: v.from.to_string(),
        line: Some(v.line),
        note: crate::tr!("context.rule_violation", target = v.target),
    }));
    Some(FocusView::new("module", crate::tr!("context.module_title", name = name(node)), pointers))
}

fn rule(partition: &Partition, id: &str) -> Option<FocusView> {
    let graph = partition.modules_for_check(None, false).ok()?;
    let rule = graph.rules.iter().find(|r| r.id == id)?;
    let name = if rule.label.get().trim().is_empty() { crate::tr!("context.rule_default", from = rule.from.join(&crate::tr!("context.separator")), to = rule.to.join(&crate::tr!("context.separator"))) } else { rule.label.get().to_owned() };
    let pointers = graph.violations.items.iter().filter(|v| v.rule == id).map(|v| Pointer {
        path: v.from.to_string(),
        line: Some(v.line),
        note: crate::tr!("context.named_violation", name = name, target = v.target),
    }).collect();
    Some(FocusView::new("rule", crate::tr!("context.rule_title", name = name), pointers))
}

fn drift(report: &DriftReport, path: &str) -> Option<FocusView> {
    let path = normalize(path).ok()?;
    let doc = report.docs.iter().find(|d| d.path == path.as_ref())?;
    let pointers = doc.findings.iter().map(|f| Pointer {
        path: doc.path.clone(),
        line: Some(f.line()),
        note: match f {
            DriftFinding::Renamed { raw, new_path, .. } => crate::tr!("context.renamed", raw = raw, new_path = new_path),
            DriftFinding::Gone { raw, .. } => crate::tr!("context.gone", raw = raw),
            DriftFinding::RemovedName { name, evidence, .. } => match &evidence.commit {
                Some(c) => crate::tr!("context.removed_committed", name = name, path = evidence.path, commit = c.short),
                None => crate::tr!("context.removed_uncommitted", name = name, path = evidence.path),
            },
            DriftFinding::ChangedAfter { target, commits, .. } => crate::tr!("context.possibly_outdated", target = target, commits = commits),
        },
    }).collect();
    let title = if doc.title.trim().is_empty() { &doc.path } else { &doc.title };
    Some(FocusView::new("drift", crate::tr!("context.drift_title", title = title), pointers))
}

pub fn resolve(partition: &Partition, report: Option<&DriftReport>, wanted: &[Focus]) -> Vec<FocusView> {
    let mut seen = Vec::with_capacity(wanted.len().min(MAX_FOCUS));
    for focus in wanted {
        if seen.len() < MAX_FOCUS && !seen.contains(&focus) {
            seen.push(focus);
        }
    }
    seen.into_iter().filter_map(|focus| match focus {
        Focus::Impact { path } => impact(partition, path),
        Focus::Module { id } => module(partition, id),
        Focus::Rule { id } => rule(partition, id),
        Focus::Drift { path } => report.and_then(|r| drift(r, path)),
    }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{config::Settings, refs::index::RefIndex, scan::Repo};
    use std::{fs, sync::Arc};

    #[test]
    fn focus_caps_entries_and_pointers_and_skips_unknown_targets() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("hub.md"), "# hub\n").unwrap();
        for folder in ["notes", "drafts"] {
            fs::create_dir_all(dir.path().join(folder)).unwrap();
            for n in 0..25 {
                fs::write(dir.path().join(format!("{folder}/n{n:02}.md")), "[hub](../hub.md)\n").unwrap();
            }
        }
        let root = crate::scan::root(dir.path()).unwrap();
        let settings = Settings::load(&root, None).unwrap();
        let repo = Arc::new(Repo::scan(root, settings).unwrap());
        let refs = Arc::new(RefIndex::scan(&repo).unwrap());
        let partition = Partition::new(repo, refs);
        let wanted = [
            Focus::Impact { path: "hub.md".into() },
            Focus::Impact { path: "hub.md".into() },
            Focus::Module { id: "nowhere".into() },
            Focus::Rule { id: "nowhere".into() },
            Focus::Drift { path: "hub.md".into() },
            Focus::Module { id: "notes".into() },
        ];
        let views = resolve(&partition, None, &wanted);
        assert_eq!(views.len(), 1);
        assert_eq!((views[0].kind, views[0].total, views[0].pointers.len()), ("impact", 50, POINTERS));
        assert!(views[0].pointers.iter().all(|p| p.note.starts_with("直接引用") && p.line == Some(1)));
        let module = resolve(&partition, None, &[Focus::Module { id: "notes".into() }]);
        assert_eq!(module.len(), 1);
        assert_eq!((module[0].pointers[0].path.as_str(), module[0].pointers[0].note.as_str()), ("notes", "模組範圍"));
    }
}
