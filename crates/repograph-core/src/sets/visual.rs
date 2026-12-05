use super::candidates::Cluster;
use crate::{scan::FileEntry, thumbs::fingerprints::{Fingerprint, FingerprintIndex}};
use std::collections::HashMap;

const MAX_GROUP: usize = 8;
const CLUE: &str = "圖像相近：主體與中央細節的指紋距離皆不超過 3";

pub(super) fn extend(files: &[&FileEntry], prints: &FingerprintIndex, groups: &mut Vec<Cluster<'_>>) {
    let photos: Vec<_> = files.iter().enumerate().filter_map(|(i, f)| {
        let &fp = prints.hashes.get(f.path.as_ref())?;
        fp.distinctive().then_some((i, fp))
    }).collect();
    if photos.len() < 2 {
        return;
    }
    // At distance <= 3, at least one of four disjoint 16-bit bands must be identical.
    let bands: [HashMap<u16, Vec<usize>>; 4] = std::array::from_fn(|b| {
        let mut table = HashMap::<_, Vec<_>>::new();
        for (n, &(_, fp)) in photos.iter().enumerate() {
            table.entry(fp.band(b)).or_default().push(n);
        }
        table
    });
    let mut owner = vec![None; files.len()];
    for (i, group) in groups.iter().enumerate() {
        for &m in &group.paths {
            owner[m] = Some(i);
        }
    }
    let mut claimed = vec![false; photos.len()];
    let mut seen = vec![usize::MAX; photos.len()];
    let mut near = Vec::<(usize, Fingerprint)>::with_capacity(MAX_GROUP);
    'seed: for (seed, &(file, fp)) in photos.iter().enumerate() {
        if claimed[seed] {
            continue;
        }
        near.clear();
        for (b, table) in bands.iter().enumerate() {
            for &n in &table[&fp.band(b)] {
                if seen[n] == seed {
                    continue;
                }
                seen[n] = seed;
                let other = photos[n].1;
                if fp.distance(other) > 3 {
                    continue;
                }
                // Consider the whole neighborhood, not just unclaimed photos: never slice a common template into batches.
                if n < seed || claimed[n] || near.len() == MAX_GROUP
                    || near.iter().any(|&(_, p)| p.distance(other) > 3)
                {
                    continue 'seed;
                }
                near.push((n, other));
            }
        }
        if near.len() < 2 {
            continue;
        }
        let mut anchor = None;
        let mut added = 0;
        for &(n, _) in &near {
            if let Some(g) = owner[photos[n].0] {
                if anchor.is_some_and(|a| a != g) {
                    continue 'seed;
                }
                anchor = Some(g);
            } else {
                added += 1;
            }
        }
        let group = if let Some(g) = anchor {
            if groups[g].paths.len() + added > MAX_GROUP {
                continue;
            }
            &mut groups[g]
        } else {
            groups.push(Cluster {
                key: format!("圖像：{}", files[file].path),
                paths: Vec::with_capacity(added),
                clues: Vec::new(),
                folder: None,
            });
            groups.last_mut().unwrap()
        };
        for &(n, _) in &near {
            claimed[n] = true;
            let i = photos[n].0;
            if owner[i].is_none() {
                group.paths.push(i);
            }
        }
        if added > 0 {
            group.paths.sort_unstable();
        }
        if !group.clues.iter().any(|s| s == CLUE) {
            group.clues.push(CLUE.into());
        }
    }
}
