use crate::{
    api::*,
    error::missing,
    paths::{name, parent},
    scan::Repo,
};
use anyhow::Result;
pub fn children<'a>(repo: &'a Repo, path: &'a str, noise: bool) -> Result<TreeResponse<'a>> {
    if !repo.dirs.contains_key(path) {
        return Err(missing(path));
    }
    let mut children = Vec::new();
    for (p, d) in &repo.dirs {
        if p.is_empty() || parent(p) != path {
            continue;
        }
        let z = repo.settings.config.owner(p).map(|(i, _)| i);
        let hidden = repo.settings.noise(p, true, z);
        if hidden && !noise {
            continue;
        }
        let zone = repo.zone(z);
        let has_children = d.files > 0
            || repo
                .dirs
                .range::<str, _>((
                    std::ops::Bound::Excluded(p.as_ref()),
                    std::ops::Bound::Unbounded,
                ))
                .take_while(|(q, _)| q.starts_with(&**p))
                .any(|(q, _)| parent(q) == p.as_ref());
        children.push(TreeNode {
            name: name(p),
            path: p,
            ty: "dir",
            size: d.bytes,
            files: Some(d.files),
            kind: None,
            zone: zone.map(|(id, _)| id),
            role: zone.map(|(_, z)| z.role),
            git: None,
            noise: hidden,
            has_children,
        });
    }
    for f in &repo.files {
        if parent(&f.path) != path || !noise && f.noise {
            continue;
        }
        let z = repo.zone(f.zone);
        children.push(TreeNode {
            name: name(&f.path),
            path: &f.path,
            ty: "file",
            size: f.size,
            files: None,
            kind: Some(f.kind),
            zone: z.map(|(id, _)| id),
            role: z.map(|(_, z)| z.role),
            git: f.git,
            noise: f.noise,
            has_children: false,
        });
    }
    Ok(TreeResponse { path, children })
}
