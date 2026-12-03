use super::{disk, protection};
use crate::{
    api::*,
    error::{DomainError, vanished},
    identity::Identity,
    refs::index::RefIndex,
    scan::Repo,
};
use anyhow::Result;
use rayon::prelude::*;
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs::File,
    io::Read,
};
pub(super) fn fingerprint(mut f: &File, buf: &mut [u8]) -> Result<([u8; 32], Identity, u64)> {
    let m = f.metadata()?;
    let id = Identity::of(&m);
    let mut hash = Sha256::new();
    loop {
        let n = f.read(buf)?;
        if n == 0 {
            break;
        }
        hash.update(&buf[..n]);
    }
    if Identity::of(&f.metadata()?) != id {
        return Err(DomainError::SourceChanged("確認內容指紋時檔案".into()).into());
    }
    Ok((hash.finalize().into(), id, m.len()))
}
const SIDECAR_SUFFIXES: [&str; 2] = [".import", ".uid"];

pub(super) fn sidecars(repo: &Repo, p: &str) -> Result<Vec<(String, Identity, u64)>> {
    let mut out = Vec::new();
    for suffix in SIDECAR_SUFFIXES {
        let name = format!("{p}{suffix}");
        let disk = repo.root.join(&name);
        match std::fs::symlink_metadata(&disk) {
            Ok(_) => (),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(e.into()),
        }
        disk::ordinary(&repo.root, &repo.settings, &name)?;
        let m = repo.open(&name)?.metadata()?;
        out.push((name, Identity::of(&m), m.len()));
    }
    Ok(out)
}
#[derive(Default)]
struct Copies<'a> {
    paths: Vec<&'a str>,
    outside_basket: usize,
}

pub fn plan(repo: &Repo, refs: &RefIndex, c: &CatalogFile) -> Result<CleanupPlan> {
    let selected: Vec<_> = c
        .assets
        .iter()
        .filter(|(_, m)| m.cleanup == Some(Cleanup::ToClean))
        .filter_map(|(p, m)| repo.file(p).filter(|f| f.kind.media()).map(|f| (f, m)))
        .collect();
    if selected.is_empty() {
        return Ok(CleanupPlan::default());
    }
    let sizes: HashSet<_> = selected.iter().map(|(f, _)| f.size).collect();
    // Only hash peers with a basket size. This also works during initial/background hygiene and never trusts an old duplicate group.
    let hashes: Vec<_> = repo
        .files
        .par_iter()
        .filter(|f| sizes.contains(&f.size))
        .map_init(
            || vec![0; 64 * 1024],
            |buf, f| -> Result<_> {
                let file = match repo.open(&f.path) {
                    Err(e) if vanished(&e) => return Ok(None),
                    r => r?,
                };
                let (hash, _, size) = fingerprint(&file, buf)?;
                Ok(Some((f, hash, size)))
            },
        )
        .collect::<Result<Vec<_>>>()?
        .into_iter()
        .flatten()
        .collect();
    let mut by_path = HashMap::new();
    let mut by_hash: HashMap<_, Copies<'_>> = HashMap::new();
    for (f, hash, size) in hashes {
        by_path.insert(f.path.as_ref(), (hash, size));
        if size != 0 {
            let path = f.path.as_ref();
            let copies = by_hash.entry(hash).or_default();
            copies.paths.push(path);
            // A basket item's sidecars leave with it; they are not surviving copies either.
            let primary = SIDECAR_SUFFIXES
                .iter()
                .find_map(|s| path.strip_suffix(s))
                .unwrap_or(path);
            let moves_with_basket = c
                .assets
                .get(primary)
                .is_some_and(|m| m.cleanup == Some(Cleanup::ToClean))
                && repo.file(primary).is_some_and(|f| f.kind.media());
            if !moves_with_basket {
                copies.outside_basket += 1;
            }
        }
    }
    let mut result = CleanupPlan::default();
    for (f, m) in selected {
        let Some(&(hash, mut size)) = by_path.get(f.path.as_ref()) else {
            continue;
        };
        disk::ordinary(&repo.root, &repo.settings, &f.path)?;
        let sides = sidecars(repo, &f.path)?;
        size += sides.iter().map(|s| s.2).sum::<u64>();
        let copies = by_hash.get(&hash);
        let outside = copies.map_or(0, |g| g.outside_basket);
        let duplicates: Vec<_> = copies
            .into_iter()
            .flat_map(|g| &g.paths)
            .copied()
            .filter(|p| *p != f.path.as_ref())
            .map(str::to_owned)
            .collect();
        let z = repo.zone(f.zone);
        let role = z.map(|(_, z)| z.role);
        let usage = refs.usage(&f.path);
        let reasons = protection::reasons(usage.used, role, Some(m));
        let (risk, notes) =
            protection::assessment(&usage, &reasons, f.git, outside, duplicates.len() - outside);
        if reasons.is_empty() {
            result.bytes += size;
        } else {
            result.protected += 1;
        }
        result.items.push(CleanupCandidate {
            path: f.path.to_string(),
            kind: f.kind,
            size,
            sha256: hex::encode(hash),
            zone: z.map(|(id, _)| id.into()),
            role,
            git: f.git,
            reasons,
            risk,
            notes,
            sidecars: sides.into_iter().map(|s| s.0).collect(),
            duplicates,
        });
    }
    Ok(result)
}
