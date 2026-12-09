use super::*;
use crate::{
    config::Settings,
    refs::extracted::{Contribution, Contributions, Origin},
    scan::Repo,
};
use serde_json::{Value, json};
use std::{collections::BTreeMap, fs, path::Path, sync::Arc, time::Duration};

fn put(root: &Path, path: &str, text: &str) {
    let p = root.join(path);
    fs::create_dir_all(p.parent().unwrap()).unwrap();
    fs::write(p, text).unwrap();
}
fn scan(root: &Path) -> Arc<Repo> {
    Arc::new(Repo::scan(root.into(), Settings::load(root, None).unwrap()).unwrap())
}
fn index(repo: &Arc<Repo>, edges: &[(&str, &str, usize)]) -> Partition {
    let mut items: BTreeMap<&str, Vec<Value>> = BTreeMap::new();
    for &(from, to, line) in edges {
        items.entry(from).or_default().push(json!({"kind":"uses","line":line,"target":to}));
    }
    let files = items
        .into_iter()
        .map(|(p, refs)| (p.into(), serde_json::from_value(json!({"refs":refs,"facets":{}})).unwrap()))
        .collect();
    let plugin = Contribution {
        origin: Arc::new(Origin { plugin_id: "fixture".into(), revision: "1".into() }),
        files,
    };
    let refs = Arc::new(RefIndex::scan(repo).unwrap())
        .with_extracted(repo, &Contributions::from([("fixture".into(), Arc::new(plugin))]));
    Partition::new(repo.clone(), refs)
}
fn graph(root: &Path) -> ModuleGraph {
    let repo = scan(root);
    index(&repo, &[]).modules(None, false).unwrap()
}
#[test]
fn bounded_partition_collapses_chains_and_drills_into_the_remainder() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for i in 0..112 {
        put(root, &format!("d{i:03}/mid/leaf/x.zz"), "");
    }
    let a = graph(root);
    assert!((10..=25).contains(&a.nodes.len()));
    assert_eq!(a.nodes.iter().map(|b| b.files).sum::<usize>(), 112);
    let rest = a.nodes.iter().find(|b| b.kind == ModuleKind::Rest).unwrap();
    assert!(rest.drill);
    assert_eq!(rest.files, rest.paths.len());
    assert!(a.nodes.iter().filter(|b| b.kind == ModuleKind::Dir).all(|b| b.id.ends_with("/mid/leaf")));
    let repo = scan(root);
    let inner = index(&repo, &[]).modules(Some(&rest.id), false).unwrap();
    assert!(inner.nodes.len() <= 25 && inner.nodes.len() > 1);
    assert_eq!(inner.nodes.iter().map(|b| b.files).sum::<usize>(), rest.files);
    let snapshot =
        |g: &ModuleGraph| g.nodes.iter().map(|b| (b.id.clone(), b.layer, b.order)).collect::<Vec<_>>();
    assert_eq!(snapshot(&a), snapshot(&graph(root)));
    put(root, "d000/mid/leaf/y.zz", "");
    assert_eq!(snapshot(&a), snapshot(&graph(root)));
    fs::rename(root.join("d000"), root.join("a001")).unwrap();
    let renamed = graph(root);
    assert_eq!(a.nodes.len(), renamed.nodes.len());
    assert_eq!(renamed.nodes[0].id, "a001/mid/leaf");
}
#[test]
fn wide_split_keeps_the_most_connected_children_and_restores_the_others_on_drill() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for i in 0..30 {
        put(root, &format!("wide/d{i:02}/x"), "");
    }
    put(root, "wide/direct", "");
    put(root, "wide/d29/y", "");
    put(root, "wide/d27/y", "");
    for i in 0..9 {
        put(root, &format!("small{i}/x"), "");
    }
    let sources: Vec<_> = (0..20).map(|i| format!("wide/d{i:02}/x")).collect();
    let mut edges = vec![
        ("wide/d29/x", "wide/d29/y", 1),
        ("wide/d29/x", "wide/d29/y", 2),
        ("wide/d28/x", "wide/d28", 1),
        ("wide/d28/x", "wide/d28", 2),
        ("wide/d27/x", "small0/x", 1),
        ("wide/d26/x", "small0/x", 1),
        ("wide/d26/x", "small0/x", 2),
        ("small0/x", "wide/d25/x", 1),
        ("small0/x", "wide/d25/x", 2),
        ("wide/d24/x", "wide/d24", 1),
    ];
    edges.extend(sources.iter().map(|p| (p.as_str(), "small0/x", 1)));
    let partition = index(&scan(root), &edges);
    let map = partition.modules(None, false).unwrap();
    assert_eq!(map.nodes.len(), 25);
    let children: Vec<_> = map
        .nodes
        .iter()
        .filter(|n| n.kind == ModuleKind::Dir && n.id.starts_with("wide/"))
        .map(|n| n.id.as_str())
        .collect();
    assert_eq!(
        children,
        [
            "wide/d00", "wide/d01", "wide/d02", "wide/d03", "wide/d04", "wide/d05", "wide/d06", "wide/d07",
            "wide/d08", "wide/d09", "wide/d25", "wide/d26", "wide/d27", "wide/d28", "wide/d29"
        ]
    );
    let rest = map.nodes.iter().find(|n| n.id == "rest:wide").unwrap();
    assert!(rest.drill && rest.paths.iter().any(|p| p == "wide/direct"));
    let inner = partition.modules(Some(&rest.id), false).unwrap();
    let mut visible: Vec<_> = inner.nodes.iter().filter(|n| !n.context).flat_map(|n| &n.paths).collect();
    visible.sort_unstable();
    assert_eq!(visible, rest.paths.iter().collect::<Vec<_>>());
    put(root, "repograph.toml", "[[modules.groups]]\nid='wide'\nlabel='Wide'\npaths=['wide']\n");
    let grouped = index(&scan(root), &edges);
    let inner = grouped.modules(Some("rest:wide@group:wide"), false).unwrap();
    assert!(inner.nodes.iter().any(|n| n.id == "loose:wide@group:wide" && !n.context));
}

#[test]
fn one_eighth_threshold_is_strict() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for i in 0..10 {
        put(root, &format!("pivot/branch{}/{i}", i % 2), "");
        for n in 0..7 {
            put(root, &format!("peer{i}/f{n}"), "");
        }
    }
    let repo = scan(root);
    let mut edges: Vec<_> = (1..=7).map(|line| ("peer0/f0", "peer1/f0", line)).collect();
    edges.push(("pivot/branch0/0", "pivot/branch1/1", 1));
    let before = index(&repo, &edges).modules(None, false).unwrap();
    assert!(before.nodes.iter().any(|n| n.id == "pivot" && n.files == 10));
    edges.push(("pivot/branch0/0", "pivot/branch1/1", 2));
    let expanded = index(&repo, &edges).modules(None, false).unwrap();
    assert!(expanded.nodes.iter().any(|n| n.id == "pivot/branch0"));
    assert!(!expanded.nodes.iter().any(|n| n.id == "pivot"));
}

#[test]
fn small_edgeless_siblings_release_slots_for_a_large_split() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for i in 0..18 {
        for j in 0..6 {
            put(root, &format!("big/d{i:02}/{j}"), "");
        }
    }
    for i in 0..10 {
        put(root, &format!("tiny{i}/leaf/x"), "");
    }
    let map = index(&scan(root), &[("big/d00/0", "big/d01/0", 1)]).modules(None, false).unwrap();
    assert!(map.nodes.iter().any(|n| n.id == "big/d17"));
    assert_eq!(map.nodes.iter().find(|n| n.id == "rest:.").unwrap().files, 10);
    assert_eq!(map.nodes.iter().map(|n| n.files).sum::<usize>(), 118);
    assert!(map.nodes.len() <= 25);
}

#[test]
fn internal_rows_outrank_files_and_inbound_rows_when_slots_compete() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for i in 0..14 {
        put(root, &format!("dense/d{i:02}/x.js"), "");
        for file in ["x.js", "y.js"] {
            put(root, &format!("users/d{i:02}/{file}"), "");
        }
    }
    for i in 0..40 {
        put(root, &format!("media/batch{}/{i}.png", i % 4), "");
    }
    for i in 0..7 {
        put(root, &format!("peer{i}/x"), "");
    }
    let repo = scan(root);
    assert_eq!(index(&repo, &[]).modules(None, false).unwrap().nodes.len(), 10);
    let mut edges: Vec<_> = (1..=16).map(|line| ("dense/d00/x.js", "dense/d01/x.js", line)).collect();
    edges.extend((1..=6).map(|line| ("users/d00/x.js", "users/d01/x.js", line)));
    edges.extend((1..=20).map(|line| ("peer0/x", "users/d01/x.js", line)));
    let map = index(&repo, &edges).modules(None, false).unwrap();
    let has = |id: &str| map.nodes.iter().any(|n| n.id == id);
    assert!(has("dense/d13") && !has("dense"));
    assert!(has("media") && has("users/d00") && has("users/d01") && has("rest:users"));
}

#[test]
fn pinned_files_do_not_inflate_residual_directory_density() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for p in ["mixed/pinned/file", "mixed/a/x", "mixed/b/y"] {
        put(root, p, "");
    }
    for i in 0..8 {
        put(root, &format!("peer{i}/x"), "");
    }
    put(root, "repograph.toml", "[[modules.groups]]\nid='g'\nlabel='Pinned'\npaths=['mixed/pinned']\n");
    let repo = scan(root);
    let mut edges: Vec<_> = (1..=9).map(|line| ("mixed/a/x", "mixed/pinned/file", line)).collect();
    edges.push(("mixed/b/y", "mixed", 1));
    let before = index(&repo, &edges).modules(None, false).unwrap();
    assert!(before.nodes.iter().any(|n| n.id == "mixed" && n.files == 2));
    edges.extend((1..=2).map(|line| ("mixed/a/x", "mixed/b", line)));
    let after = index(&repo, &edges).modules(None, false).unwrap();
    assert!(after.nodes.iter().any(|n| n.id == "mixed/b"));
    assert!(!after.nodes.iter().any(|n| n.id == "mixed"));
}

#[test]
fn map_marks_cycles_layers_and_scope_context_but_checks_all_rules() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for p in ["a/a/one.js", "a/b/two.js", "b/x.js", "b/y.js", "c/x.js", "d/read.md"] {
        put(root, p, "");
    }
    put(
        root,
        "repograph.toml",
        "[[modules.groups]]
id='aa'
label='A'
paths=['a']
[[modules.rules]]
id='limit'
label='Limit'
from=['.']
to=['b']
",
    );
    let repo = scan(root);
    let refs = index(
        &repo,
        &[
            ("a/a/one.js", "b/x.js", 2),
            ("a/a/one.js", "b/x.js", 2),
            ("b/x.js", "a/a/one.js", 1),
            ("b/y.js", "b/x.js", 3),
            ("c/x.js", "a/a/one.js", 1),
            ("d/read.md", "b/x.js", 1),
        ],
    );
    let g = refs.modules(None, false).unwrap();
    assert_eq!(g.cycles, vec![vec!["b", "group:aa"]]);
    let e = g.edges.iter().find(|e| e.from == "group:aa").unwrap();
    assert_eq!((e.files, e.refs, e.cycle, e.violations), (1, 1, true, 1));
    assert_eq!(e.rule.as_deref(), Some("limit"));
    assert_eq!(g.violations.total, 1);
    assert_eq!(g.violations.items[0].line, 2);
    let layer = |id| g.nodes.iter().find(|b| b.id == id).unwrap().layer;
    assert!(layer("c") < layer("b"));
    assert_eq!(layer("group:aa"), layer("b"));
    let docs = refs.modules(None, true).unwrap();
    assert_eq!(docs.edges.len(), g.edges.len() + 1);
    assert_eq!(docs.violations.total, 1);
    let inside = refs.modules(Some("group:aa"), false).unwrap();
    assert_eq!(inside.violations.total, 1);
    assert_eq!(
        inside.nodes.iter().filter(|n| n.context).map(|n| n.id.as_str()).collect::<Vec<_>>(),
        ["b", "c"]
    );
    assert!(inside.edges.iter().any(|e| e.from == "a/a" && e.to == "b"));
    assert!(refs.modules(Some("nowhere"), false).is_err());
}
#[test]
fn reverse_walk_bounds_samples_and_counts_directory_imports_once() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for p in ["pkg/x.js", "pkg/y.js", "other/second.js", "other/doc.md"] {
        put(root, p, "");
    }
    put(root, "other/doc.md", "[folder](../pkg)");
    let paths: Vec<_> = (0..36).map(|i| format!("direct/p{i:02}.js")).collect();
    let mut edges = Vec::new();
    for p in &paths {
        put(root, p, "");
        for line in 1..=4 {
            edges.push((p.as_str(), "pkg", line));
        }
        edges.push(("other/second.js", p.as_str(), 1));
    }
    let repo = scan(root);
    let refs = index(&repo, &edges);
    let result = refs.impact("pkg/x.js", false).unwrap();
    let first = &result.direct.groups[0];
    assert_eq!((result.direct.files, first.items.len(), result.direct.refs), (36, 30, 144));
    assert_eq!(first.items[0].lines.iter().map(|l| l.line).collect::<Vec<_>>(), [1, 2, 3]);
    let second = &result.second.groups[0].items[0];
    assert_eq!(second.path.as_ref(), "other/second.js");
    assert_eq!(second.refs, 36);
    assert_eq!(
        second.via.iter().map(|p| p.as_ref()).collect::<Vec<_>>(),
        ["direct/p00.js", "direct/p01.js", "direct/p02.js"]
    );
    let directory = refs.impact("pkg", false).unwrap();
    assert_eq!((directory.files, directory.direct.files, directory.direct.refs), (2, 37, 145));
    let limited = refs.limited("pkg/x.js", false, 2, Duration::from_secs(60)).unwrap();
    assert!(!limited.direct.complete && !limited.second.complete);
    assert_eq!(limited.direct.refs, 2);
    let limited = refs.limited("pkg/x.js", false, 145, Duration::from_secs(60)).unwrap();
    assert!(limited.direct.complete && !limited.second.complete);
    assert!(refs.impact("gone.zz", false).is_err());
}
#[test]
fn directory_target_spanning_modules_does_not_create_edges_or_violations() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for p in ["use/x.js", "lib/a/x.js", "lib/b/y.js"] {
        put(root, p, "");
    }
    put(
        root,
        "repograph.toml",
        "[[modules.rules]]
id='r'
label='r'
from=['use']
to=['lib']
",
    );
    let repo = scan(root);
    let refs = index(&repo, &[("use/x.js", "lib", 1), ("use/x.js", "lib/a", 2)]);
    let g = refs.modules(None, false).unwrap();
    assert_eq!(g.edges.len(), 1);
    assert_eq!((g.edges[0].to.as_str(), g.edges[0].refs, g.violations.total), ("lib/a", 1, 1));
    assert_eq!(refs.impact("lib/a/x.js", false).unwrap().direct.refs, 1);
}

#[test]
fn overflow_keeps_the_largest_human_groups_and_recovers_the_rest_on_drill() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let mut cfg = String::new();
    for n in 0..28 {
        put(root, &format!("p{n:02}/x.zz"), "");
        cfg.push_str(&format!("[[modules.groups]]\nid='g{n:02}'\nlabel='G{n}'\npaths=['p{n:02}']\n"));
    }
    put(root, "p27/y.zz", "");
    put(root, "ungrouped/file.zz", "");
    put(root, "repograph.toml", &cfg);
    let repo = scan(root);
    let refs = index(&repo, &[]);
    let top = refs.modules(None, false).unwrap();
    assert_eq!(top.nodes.len(), 25);
    assert!(top.nodes.iter().any(|n| n.id == "group:g27"));
    assert!(!top.nodes.iter().any(|n| n.id == "group:g23"));
    let inner = refs.modules(Some("rest:."), false).unwrap();
    assert_eq!(
        inner.nodes.iter().filter(|n| n.kind == ModuleKind::Group).map(|n| n.id.as_str()).collect::<Vec<_>>(),
        ["group:g23", "group:g24", "group:g25", "group:g26"]
    );
    assert!(inner.nodes.iter().any(|n| n.paths.iter().any(|p| p == "ungrouped")));
    assert!(refs.modules(Some("group:g23"), false).unwrap().nodes.iter().any(|n| n.files == 1));
}

#[test]
fn bounds_response_evidence_without_hiding_violations_from_the_cli() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for p in ["a/x.js", "b/y.js"] {
        put(root, p, "");
    }
    put(root, "repograph.toml", "[[modules.rules]]\nid='limit'\nlabel='Limit'\nfrom=['a']\nto=['b']\n");
    let repo = scan(root);
    let edges: Vec<_> = (1..=503).map(|line| ("a/x.js", "b/y.js", line)).collect();
    let refs = index(&repo, &edges);
    let g = refs.modules(None, false).unwrap();
    assert_eq!((g.violations.total, g.violations.items.len(), g.violations.items[499].line), (503, 500, 500));
    assert_eq!(refs.modules_for_check(None, false).unwrap().violations.items[502].line, 503);
}

#[test]
fn noise_sources_require_opt_in_and_broken_targets_retain_inbound_evidence() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "repograph.toml", "[scan]\nnoise_dirs=['scratch']\n");
    put(root, "scratch/reader.md", "[target](../main/x.txt)");
    put(root, "main/x.txt", "");
    put(root, "notes/link.md", "[gone](../main/gone.txt)");
    let repo = scan(root);
    let refs = index(&repo, &[]);
    assert_eq!(refs.impact("main/x.txt", false).unwrap().direct.files, 0);
    let with_noise = refs.impact("main/x.txt", true).unwrap();
    assert_eq!(with_noise.direct.groups[0].module, "scratch");
    assert_eq!(with_noise.direct.groups[0].items[0].path.as_ref(), "scratch/reader.md");
    let missing = refs.impact("main/gone.txt", false).unwrap();
    assert_eq!(missing.ty, TargetType::Missing);
    assert_eq!(missing.direct.groups[0].items[0].path.as_ref(), "notes/link.md");
}

#[test]
fn partial_group_has_stable_distinct_loose_id_even_when_its_neighbour_is_absent() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for p in ["p/left.js", "p/right.js", "p/shared.js", "p/nested/x.js"] {
        put(root, p, "");
    }
    put(
        root,
        "repograph.toml",
        "[scan]\nnoise_files=['repograph.toml']\n[[modules.groups]]\nid='pair'\nlabel='Pair'\npaths=['p/left.js','p/right.js']\n",
    );
    let repo = scan(root);
    let scope = Some("group:pair");
    let refs = index(&repo, &[]);
    let isolated = refs.modules(scope, false).unwrap();
    assert_eq!(isolated.nodes[0].id, "loose:p@group:pair");
    let refs = index(&repo, &[("p/shared.js", "p/left.js", 1)]);
    let linked = refs.modules(scope, false).unwrap();
    assert!(linked.nodes.iter().any(|n| n.id == "loose:p" && n.context));
    assert!(linked.nodes.iter().any(|n| n.id == "loose:p@group:pair" && !n.context));
    assert_eq!((&linked.edges[0].from[..], &linked.edges[0].to[..]), ("loose:p", "loose:p@group:pair"));
}

#[test]
fn root_group_drills_and_published_imports_refresh_both_views() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for p in ["a/x.js", "b/y.js"] {
        put(root, p, "");
    }
    put(root, "repograph.toml", "[[modules.groups]]\nid='whole'\nlabel='Whole'\npaths=['.']\n");
    let initial = crate::index::Index::build(root.into(), Settings::load(root, None).unwrap()).unwrap();
    let top = initial.partition.modules(None, false).unwrap();
    assert!(top.nodes.iter().any(|n| n.id == "group:whole" && n.drill));
    let scope = Some("group:whole");
    let before = initial.partition.modules(scope, false).unwrap();
    assert!(before.nodes.iter().any(|n| n.id == "a"));
    assert!(before.edges.is_empty());
    assert_eq!(initial.partition.impact("b/y.js", false).unwrap().direct.files, 0);
    let files = BTreeMap::from([(
        "a/x.js".into(),
        serde_json::from_value(json!({
            "facets":{},"refs":[{"kind":"uses","target":"b/y.js","line":7}]
        }))
        .unwrap(),
    )]);
    let plugin =
        Contribution { origin: Arc::new(Origin { plugin_id: "test".into(), revision: "1".into() }), files };
    let updated = initial.with_contributions(Contributions::from([("test".into(), Arc::new(plugin))]));
    let map = updated.partition.modules(scope, false).unwrap();
    assert!(map.edges.iter().any(|e| e.from == "a" && e.to == "b" && e.refs == 1));
    assert_eq!(updated.partition.impact("b/y.js", false).unwrap().direct.groups[0].items[0].lines[0].line, 7);
    assert_eq!(initial.partition.impact("b/y.js", false).unwrap().direct.files, 0);
}
