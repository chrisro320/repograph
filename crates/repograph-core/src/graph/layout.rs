use super::{ModuleEdge, ModuleNode};
use std::collections::HashMap;

pub(super) fn arrange(nodes: &mut [ModuleNode], edges: &mut [ModuleEdge]) -> Vec<Vec<String>> {
    let n = nodes.len();
    let ids: HashMap<_, _> = nodes.iter().enumerate().map(|(i, v)| (v.id.as_str(), i)).collect();
    let mut down = vec![Vec::new(); n];
    let mut up = vec![Vec::new(); n];
    for e in edges.iter() {
        let (a, b) = (ids[e.from.as_str()], ids[e.to.as_str()]);
        down[a].push(b);
        up[b].push(a);
    }
    fn visit(i: usize, graph: &[Vec<usize>], seen: &mut [bool], order: &mut Vec<usize>) {
        if std::mem::replace(&mut seen[i], true) {
            return;
        }
        for &j in &graph[i] {
            visit(j, graph, seen, order);
        }
        order.push(i);
    }
    let mut seen = vec![false; n];
    let mut order = Vec::new();
    for i in 0..n {
        visit(i, &down, &mut seen, &mut order);
    }
    seen.fill(false);
    let mut components = Vec::new();
    let mut owner = vec![0; n];
    for i in order.into_iter().rev() {
        if !seen[i] {
            let mut c = Vec::new();
            visit(i, &up, &mut seen, &mut c);
            for &j in &c {
                owner[j] = components.len();
            }
            components.push(c);
        }
    }
    let mut depth = vec![0; components.len()];
    for (i, c) in components.iter().enumerate().rev() {
        depth[i] = c
            .iter()
            .flat_map(|&v| down[v].iter())
            .map(|&j| owner[j])
            .filter(|&j| j != i)
            .map(|j| depth[j] + 1)
            .max()
            .unwrap_or(0);
    }
    let max = depth.iter().copied().max().unwrap_or(0);
    let mut cycles: Vec<Vec<String>> = components
        .iter()
        .filter(|c| c.len() > 1)
        .map(|c| {
            let mut v: Vec<_> = c.iter().map(|&i| nodes[i].id.clone()).collect();
            v.sort_unstable();
            v
        })
        .collect();
    cycles.sort_unstable();
    for e in edges {
        e.cycle = owner[ids[e.from.as_str()]] == owner[ids[e.to.as_str()]];
    }
    let mut layers = vec![Vec::new(); max + 1];
    for (n, v) in nodes.iter_mut().enumerate() {
        v.layer = max - depth[owner[n]];
        layers[v.layer].push(n);
    }
    for (i, c) in cycles.iter().enumerate() {
        for id in c {
            nodes.iter_mut().find(|v| v.id == *id).unwrap().cycle = Some(i);
        }
    }
    let mut positions = vec![0; n];
    for layer in &mut layers {
        layer.sort_by(|&a, &b| nodes[a].id.cmp(&nodes[b].id));
        for (j, &v) in layer.iter().enumerate() {
            positions[v] = j;
        }
    }
    for reverse in [false, true] {
        for j in 0..layers.len() {
            let l = if reverse { max - j } else { j };
            let mut scores: Vec<_> = layers[l]
                .iter()
                .map(|&i| {
                    let links = if reverse { &down[i] } else { &up[i] };
                    let (sum, count) = links
                        .iter()
                        .filter(|&&v| nodes[v].layer != l)
                        .fold((0, 0), |(sum, count), &v| (sum + positions[v], count + 1));
                    (if count == 0 { positions[i] as f64 } else { sum as f64 / count as f64 }, i)
                })
                .collect();
            scores.sort_by(|a, b| a.0.total_cmp(&b.0).then_with(|| nodes[a.1].id.cmp(&nodes[b.1].id)));
            for (j, (_, i)) in scores.into_iter().enumerate() {
                positions[i] = j;
            }
        }
    }
    for (i, v) in nodes.iter_mut().enumerate() {
        v.order = positions[i];
    }
    cycles
}
