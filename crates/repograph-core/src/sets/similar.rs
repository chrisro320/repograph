use crate::{api::*, assets, error::missing, hygiene::HygieneView, index::Index, thumbs::fingerprints::FingerprintIndex};
use anyhow::Result;

const MAX_DISTANCE: u32 = 8;

pub fn similar<'a>(
    i: &'a Index,
    h: &'a HygieneView,
    c: &'a CatalogFile,
    prints: &FingerprintIndex,
    id: &str,
    limit: usize,
) -> Result<SetSimilar<'a>> {
    let set = c.sets.get(id).ok_or_else(|| missing(id))?;
    let members: Vec<_> = set.members.iter().filter_map(|p| {
        prints.hashes.get(p.as_str()).map(|&fp| (p.as_str(), fp))
    }).collect();
    let mut result = SetSimilar { ready: prints.ready, items: Vec::new() };
    if members.is_empty() || limit == 0 {
        return Ok(result);
    }
    let owners = super::ownership(c);
    let mut hits: Vec<_> = i.repo.files.iter().filter_map(|f| {
        if f.noise || !f.kind.media() || owners.contains_key(f.path.as_ref()) {
            return None;
        }
        let &fp = prints.hashes.get(f.path.as_ref())?;
        let (distance, member) = members.iter().map(|&(p, m)| (fp.distance(m), p))
            .min_by_key(|&(d, _)| d)?;
        (distance <= MAX_DISTANCE).then_some((distance, f, member))
    }).collect();
    let order = |a: &(u32, &crate::scan::FileEntry, &str), b: &(u32, &crate::scan::FileEntry, &str)| {
        a.0.cmp(&b.0).then_with(|| a.1.path.cmp(&b.1.path))
    };
    let limit = limit.min(500);
    if hits.len() > limit {
        hits.select_nth_unstable_by(limit, order);
        hits.truncate(limit);
    }
    hits.sort_unstable_by(order);
    result.items = hits.into_iter().map(|(distance, f, member)| SimilarItem {
        item: assets::item(i, h, c, f, None, None), distance, member,
    }).collect();
    Ok(result)
}
