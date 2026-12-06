use super::{PreviewerDescription, extension, matches_extension, workspace::{checked_file, project_root}};
use crate::{error::invalid, paths::{normalize, parent}, scan::Repo, thumbs::fingerprints::FingerprintIndex};
use anyhow::{Context, Result};
use indexmap::IndexSet;
use serde::Serialize;
use std::{borrow::Cow, collections::BinaryHeap, fs, io, path::{Path, PathBuf}};

pub const OUTSIDE_PROJECT: &str = "這個檔案不在可預覽的專案裡";

#[derive(Serialize)]
pub struct PreviewScenes {
    pub previewer: String,
    pub target: String,
    pub using: Vec<String>,
    pub others: Vec<String>,
}

#[derive(Serialize)]
pub struct PreviewCandidateList {
    pub target: String,
    pub files: Vec<String>,
}

pub struct LookupTarget {
    path: String,
    disk: PathBuf,
}

pub struct PreviewProject {
    pub root: PathBuf,
    pub target: PathBuf,
}

impl LookupTarget {
    pub fn locate(repo: &Path, path: &str) -> Result<Self> {
        let path = normalize(path).map_err(|_| invalid(OUTSIDE_PROJECT))?;
        let disk = checked_file(repo, &path).map_err(|_| invalid(OUTSIDE_PROJECT))?;
        Ok(Self { path: path.into_owned(), disk })
    }

    pub fn supports(&self, desc: &PreviewerDescription) -> bool {
        matches_extension(extension(&self.path), &desc.target_extensions)
    }

    pub fn project(&self, repo: &Path, marker: &str) -> Option<PreviewProject> {
        let root = project_root(repo, &self.disk, marker)?;
        Some(PreviewProject { root: root.to_owned(), target: self.disk.strip_prefix(root).ok()?.to_owned() })
    }

    pub fn candidates(self, repo: &Repo, prints: Option<&FingerprintIndex>, query: Option<&str>) -> PreviewCandidateList {
        let ext = extension(&self.path);
        let same_type = repo.files.iter().map(|file| file.path.as_ref()).filter(|path| {
            !ext.is_empty() && *path != self.path && ext.eq_ignore_ascii_case(extension(path))
        });
        let folder = parent(&self.path);
        let query = query.map(lowercase);
        let target_stem = query.is_none().then(|| stem(&self.path));
        let visual = prints.and_then(|prints| Some((prints, *prints.hashes.get(self.path.as_str())?)));
        let limit = if query.is_some() { 100 } else { 24 };
        let mut ranked = BinaryHeap::new();
        for path in same_type {
            let candidate_folder = parent(path);
            let group = if let Some(query) = &query {
                if !query.is_empty() && !lowercase(path).contains(query.as_ref()) {
                    continue;
                }
                0
            } else {
                let target_stem = target_stem.as_deref().unwrap();
                let candidate_stem = stem(path);
                if candidate_stem.contains(target_stem) || target_stem.contains(candidate_stem.as_ref()) {
                    0
                } else if visual.is_some_and(|(prints, target)| {
                    prints.hashes.get(path).is_some_and(|&candidate| target.visual_distance(candidate).is_some())
                }) {
                    1
                } else if candidate_folder == folder {
                    2
                } else {
                    continue;
                }
            };
            let rank = (group, folder_distance(folder, candidate_folder), path);
            if ranked.len() == limit && ranked.peek().is_some_and(|last| rank >= *last) {
                continue;
            }
            if !checked_file(&repo.root, path).is_ok_and(|disk| disk != self.disk) {
                continue;
            }
            if ranked.len() < limit {
                ranked.push(rank);
            } else {
                *ranked.peek_mut().unwrap() = rank;
            }
        }
        let files = ranked.into_sorted_vec().into_iter().map(|(_, _, path)| path.to_owned()).collect();
        PreviewCandidateList { target: self.path, files }
    }
}

fn folder_distance(folder: &str, other: &str) -> usize {
    let mut from = folder.split_terminator('/');
    let mut to = other.split_terminator('/');
    loop {
        match (from.next(), to.next()) {
            (Some(a), Some(b)) if a == b => {}
            (a, b) => return usize::from(a.is_some()) + from.count() + usize::from(b.is_some()) + to.count(),
        }
    }
}

impl PreviewProject {
    pub fn scenes(self, repo: &Path, previewer: String, target: LookupTarget, desc: &PreviewerDescription, paths: &[String]) -> Result<PreviewScenes> {
        let using: IndexSet<_> = paths.iter().filter_map(|path| {
            let rel = normalize(path).ok()?;
            if !matches_extension(extension(&rel), &desc.scene_extensions) {
                return None;
            }
            checked_file(&self.root, &rel).ok().map(|_| rel)
        }).collect();
        let mut others = BinaryHeap::new();
        collect_other_scenes(&self.root, &self.root, desc, &using, &mut others)
            .context("無法讀取可預覽的專案資料夾。")?;
        let prefix = self.root.strip_prefix(repo)?.to_str().context("無法辨識預覽專案的資料夾名稱。")?;
        let repo_path = |path: Cow<'_, str>| if prefix.is_empty() { path.into_owned() } else { format!("{prefix}/{path}") };
        Ok(PreviewScenes {
            previewer,
            target: target.path,
            using: using.into_iter().map(repo_path).collect(),
            others: others.into_sorted_vec().into_iter().map(|path| repo_path(Cow::Owned(path))).collect(),
        })
    }
}

fn collect_other_scenes(
    root: &Path, dir: &Path, desc: &PreviewerDescription, using: &IndexSet<Cow<'_, str>>, result: &mut BinaryHeap<String>,
) -> io::Result<()> {
    const LIMIT: usize = 200;
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        let rel = path.strip_prefix(root).unwrap();
        let Some(rel) = rel.to_str() else { continue };
        if desc.keep.iter().any(|keep| Path::new(rel).starts_with(keep)) || normalize(rel).is_err() {
            continue;
        }
        let kind = entry.file_type()?;
        if kind.is_dir() {
            if !entry.file_name().as_encoded_bytes().starts_with(b".") {
                collect_other_scenes(root, &path, desc, using, result)?;
            }
        } else if matches_extension(extension(rel), &desc.scene_extensions)
            && !using.contains(rel)
            && (kind.is_file() || kind.is_symlink() && checked_file(root, rel).is_ok())
        {
            if result.len() < LIMIT {
                result.push(rel.to_owned());
            } else if rel < result.peek().unwrap().as_str() {
                let mut last = result.peek_mut().unwrap();
                last.clear();
                last.push_str(rel);
            }
        }
    }
    Ok(())
}

fn stem(path: &str) -> Cow<'_, str> {
    lowercase(Path::new(path).file_stem().and_then(|stem| stem.to_str()).unwrap_or(""))
}

fn lowercase(text: &str) -> Cow<'_, str> {
    if text.chars().any(char::is_uppercase) { Cow::Owned(text.to_lowercase()) } else { Cow::Borrowed(text) }
}
