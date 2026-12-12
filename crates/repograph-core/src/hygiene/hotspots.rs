use crate::{api::{SizeEntry, SpaceEntry, SpaceLevel}, error::missing, paths::parents, scan::Repo};
use std::{collections::HashMap, sync::Arc};

const LIMIT: usize = 30;

pub fn space(repo: &Repo, path: &str, include_noise: bool) -> anyhow::Result<SpaceLevel> {
    if !repo.dirs.contains_key(path) {
        return Err(missing(path));
    }
    let prefix = if path.is_empty() { String::new() } else { format!("{path}/") };
    let start = repo.files.partition_point(|file| file.path.as_ref() < prefix.as_str());
    let mut children = HashMap::new();
    let mut noise_files = 0;
    for file in &repo.files[start..] {
        let Some(relative) = file.path.strip_prefix(&prefix) else { break };
        if !repo.visible(file) {
            continue;
        }
        if file.noise {
            noise_files += 1;
            if !include_noise {
                continue;
            }
        }
        let slash = relative.find('/');
        let child = &file.path[..prefix.len() + slash.unwrap_or(relative.len())];
        let row = children.entry(child).or_insert_with(|| {
            let zone = repo.zone(repo.settings.config.owner(child).map(|(i, _)| i));
            SpaceEntry {
                size: SizeEntry {
                    path: Arc::from(child),
                    bytes: 0,
                    files: 0,
                    zone: zone.map(|(id, _)| id.into()),
                    role: zone.map(|(_, zone)| zone.role),
                    noise: true,
                },
                directory: slash.is_some(),
                managed_media: false,
            }
        });
        row.size.bytes += file.size;
        row.size.files += 1;
        row.size.noise &= file.noise;
        row.managed_media |= !file.noise && file.kind.media();
    }
    let mut children: Vec<_> = children.into_values().collect();
    children.sort_unstable_by(|a, b| b.size.bytes.cmp(&a.size.bytes).then_with(|| a.size.path.cmp(&b.size.path)));
    Ok(SpaceLevel { path: path.into(), children, noise_files })
}

pub(super) fn hotspots(repo: &Repo) -> Vec<SizeEntry> {
    let mut managed: HashMap<&str, (u64, usize)> = HashMap::new();
    for f in repo.files.iter().filter(|f| !f.noise) {
        for dir in parents(&f.path).filter(|p| !p.is_empty()) {
            let total = managed.entry(dir).or_default();
            total.0 += f.size;
            total.1 += 1;
        }
    }
    let owner = |p: &str| repo.settings.config.owner(p).map(|(i, _)| i);
    let noise = |p: &str| repo.settings.noise(p, true, owner(p));
    let mut managed: Vec<_> = managed.into_iter().map(|(p, (bytes, files))| (p, bytes, files, false)).collect();
    let mut noisy: Vec<_> = repo.dirs.iter()
        .filter(|(p, _)| !p.is_empty() && noise(p) && parents(p).all(|q| q.is_empty() || !noise(q)))
        .map(|(p, dir)| (p.as_ref(), dir.bytes, dir.files, true))
        .collect();
    let rank = |a: &(&str, u64, usize, bool), b: &(&str, u64, usize, bool)| b.1.cmp(&a.1).then(a.0.cmp(b.0));
    for list in [&mut managed, &mut noisy] {
        list.sort_unstable_by(rank);
        list.truncate(LIMIT);
    }
    managed.append(&mut noisy);
    managed.sort_unstable_by(rank);
    managed.into_iter()
        .map(|(p, bytes, files, noise)| {
            let zone = repo.zone(owner(p));
            SizeEntry {
                path: Arc::from(p),
                bytes,
                files,
                zone: zone.map(|(id, _)| id.into()),
                role: zone.map(|(_, z)| z.role),
                noise,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{config::Settings, hygiene::HygieneJob, refs::index::RefIndex};
    use std::fs;

    #[test]
    fn space_uses_every_sibling_once_and_filters_noise_at_any_depth() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        for i in 0..35 {
            let dir = root.join(format!("assets/item{i}"));
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("image.png"), "png").unwrap();
        }
        fs::create_dir_all(root.join("assets/item0/cache")).unwrap();
        fs::create_dir(root.join("assets-old")).unwrap();
        fs::write(root.join("assets/item0/cache/big.bin"), [1u8; 500]).unwrap();
        fs::write(root.join("assets/direct.txt"), "text").unwrap();
        fs::write(root.join("assets-old/file.txt"), "unrelated").unwrap();
        fs::write(root.join("repograph.toml"), "[scan]\ngitignore=false\nnoise_dirs=['cache']\n[zones.art]\npaths=['assets']\nnaming_rule='^[a-z.]+'").unwrap();
        let repo = Arc::new(Repo::scan(root.into(), Settings::load(root, None).unwrap()).unwrap());
        let top = space(&repo, "", false).unwrap();
        let assets = top.children.iter().find(|row| row.size.path.as_ref() == "assets").unwrap();
        assert_eq!((assets.size.bytes, assets.size.files), (109, 36));
        assert!(assets.directory && assets.managed_media);
        assert_eq!(assets.size.zone.as_deref(), Some("art"));
        for (noise, bytes) in [(false, 109), (true, 609)] {
            let level = space(&repo, "assets", noise).unwrap();
            assert_eq!(level.children.len(), 36);
            assert_eq!(level.noise_files, 1);
            assert_eq!(level.children.iter().map(|row| row.size.bytes).sum::<u64>(), bytes);
            let first = &level.children[0];
            assert_eq!(first.directory, noise);
            assert_eq!(first.size.bytes, if noise { 503 } else { 4 });
        }
        let nested = space(&repo, "assets/item0", true).unwrap();
        assert!(nested.children[0].size.noise);
        assert_eq!(nested.children[0].size.bytes, 500);
        assert!(space(&repo, "assets/direct.txt", false).is_err());
        let refs = Arc::new(RefIndex::scan(&repo).unwrap());
        let report = HygieneJob::start(repo, refs).unwrap().wait().unwrap();
        assert!(report.naming_enabled);
        assert!(report.naming.is_empty());
    }
}
