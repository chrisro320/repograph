use super::{PreviewCandidate, PreviewerDescription, Scene, SwapCommit, extension, matches_extension, swaps::{self, Apply}, workspace::checked_file};
use crate::{error::{conflict, invalid}, paths::normalize};
use anyhow::Result;
use rustix::fs::{Mode, OFlags, ResolveFlags, open, openat2};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, Read, Write},
    os::fd::AsRawFd,
    path::{Path, PathBuf},
};
use tempfile::{Builder, NamedTempFile, TempDir};

pub struct TrialFiles {
    repo: PathBuf,
    preview_root: PathBuf,
    pub workspace: PathBuf,
    workspace_dir: File,
    dir: TempDir,
    target: Option<Target>,
}

struct Target {
    path: String,
    relative: PathBuf,
    original: String,
}

pub struct PreparedTrial {
    pub target: String,
    pub original_sha256: String,
    pub candidate: String,
    pub candidate_sha256: String,
    pub changed: PathBuf,
}

impl TrialFiles {
    pub fn open(repo: PathBuf, cache: &Path, id: &str, scene: &Scene, desc: &PreviewerDescription) -> Result<Self> {
        let workspace = scene.sync(&repo, cache, id, &desc.keep)?;
        let workspace_dir = directory(&workspace)?;
        let dir = Builder::new().prefix("session-").tempdir_in(cache)?;
        fs::create_dir(dir.path().join("frames"))?;
        fs::create_dir(dir.path().join("snapshots"))?;
        Ok(Self { repo, preview_root: scene.disk_root.clone(), workspace, workspace_dir, dir, target: None })
    }

    pub fn id(&self) -> &str {
        self.dir.path().file_name().and_then(|name| name.to_str()).unwrap()
    }

    pub fn frames(&self) -> PathBuf {
        self.dir.path().join("frames")
    }

    pub fn trial(&mut self, target: &str, candidate: &str, allowed: &[String]) -> Result<PreparedTrial> {
        let bad_path = |_| invalid("請選擇預覽範圍內的一般檔案。");
        let target = normalize(target).map_err(bad_path)?;
        let target_disk = checked_file(&self.repo, &target)?;
        let rel = target_disk.strip_prefix(&self.preview_root)
            .map_err(|_| invalid("目標檔案不在這次的預覽範圍內。"))?;
        if let Some(current) = &self.target
            && current.relative != rel
        {
            return Err(conflict(format!("這次比較的目標是 {}，要換目標請先重新開始", current.path)));
        }
        let candidate = normalize(candidate).map_err(bad_path)?;
        let ext = extension(&target);
        if !matches_extension(ext, allowed) {
            return Err(invalid(format!("只能試換這些格式的檔案：{}。", allowed.iter().map(|x| format!(".{}", x.trim_start_matches('.'))).collect::<Vec<_>>().join("、"))));
        }
        if !ext.eq_ignore_ascii_case(extension(&candidate)) {
            return Err(invalid(format!("只能換成 .{ext} 檔")));
        }
        let candidate_disk = checked_file(&self.repo, &candidate)?;
        if !candidate_disk.starts_with(&self.preview_root) {
            return Err(invalid("候選檔案不在這次的預覽範圍內。"));
        }
        if candidate_disk == target_disk {
            return Err(invalid("請拖放不同的檔案來試換。"));
        }
        let (sha, bytes) = self.snapshot(&candidate_disk)?;
        let first_target = if self.target.is_none() {
            let (original, _) = self.snapshot(&target_disk)?;
            Some(Target { path: target.into_owned(), relative: rel.to_owned(), original })
        } else {
            None
        };
        replace(&self.workspace_dir, rel, bytes.as_slice())?;
        if let Some(first) = first_target {
            self.target = Some(first);
        }
        let fixed = self.target.as_ref().unwrap();
        Ok(PreparedTrial {
            target: fixed.path.clone(),
            original_sha256: fixed.original.clone(),
            candidate: candidate.into_owned(),
            candidate_sha256: sha,
            changed: fixed.relative.clone(),
        })
    }

    pub fn select(&self, sha: Option<&str>) -> Result<Option<PathBuf>> {
        let Some(target) = &self.target else { return Ok(None) };
        let snapshot = self.snapshot_path(sha.unwrap_or(&target.original));
        replace(&self.workspace_dir, &target.relative, File::open(snapshot)?)?;
        Ok(Some(target.relative.clone()))
    }

    pub fn apply(&self, catalog: &Path, scene: &str, candidate: &PreviewCandidate) -> Result<SwapCommit> {
        let target = self.target.as_ref().unwrap();
        let disk = checked_file(&self.repo, &target.path).map_err(|_| swaps::changed_target())?;
        if disk.strip_prefix(&self.preview_root).ok() != Some(target.relative.as_path()) {
            return Err(swaps::changed_target());
        }
        let rel = disk.strip_prefix(&self.repo)?.to_str().ok_or_else(swaps::changed_target)?;
        let snapshot = regular_beneath(
            &directory(&self.dir.path().join("snapshots"))?,
            Path::new(&candidate.sha256),
        )?;
        swaps::apply(&self.repo, catalog, Apply {
            target: rel, from_sha: &target.original, to_sha: &candidate.sha256,
            candidate: &candidate.path, scene, snapshot,
        })
    }

    fn snapshot(&self, disk: &Path) -> Result<(String, Vec<u8>)> {
        let mut bytes = Vec::new();
        regular_beneath(&directory(&self.repo)?, disk.strip_prefix(&self.repo)?)?
            .read_to_end(&mut bytes)?;
        let sha = hex::encode(Sha256::digest(&bytes));
        let path = self.snapshot_path(&sha);
        if !path.try_exists()? {
            let mut temp = NamedTempFile::new_in(path.parent().unwrap())?;
            temp.write_all(&bytes)?;
            temp.persist(path)?;
        }
        Ok((sha, bytes))
    }

    fn snapshot_path(&self, sha: &str) -> PathBuf {
        self.dir.path().join("snapshots").join(sha)
    }
}

impl Drop for TrialFiles {
    fn drop(&mut self) {
        if let Err(e) = self.select(None) {
            eprintln!("repograph: 無法還原預覽副本中的目標檔：{e:#}");
        }
    }
}

fn replace(workspace: &File, rel: &Path, mut input: impl Read) -> Result<()> {
    let parent = rel.parent().unwrap();
    let dir = if parent.as_os_str().is_empty() {
        None
    } else {
        Some(directory_beneath(workspace, parent)?)
    };
    let base = PathBuf::from(format!("/proc/self/fd/{}", dir.as_ref().unwrap_or(workspace).as_raw_fd()));
    let path = base.join(rel.file_name().unwrap());
    let mut temp = NamedTempFile::new_in(base)?;
    io::copy(&mut input, &mut temp)?;
    if let Ok(meta) = fs::symlink_metadata(&path)
        && meta.is_file()
    {
        temp.as_file().set_permissions(meta.permissions())?;
    }
    temp.persist(path)?;
    Ok(())
}

pub fn read_frame(frames: &Path, trial: u64, live: bool) -> io::Result<Vec<u8>> {
    let path = PathBuf::from(trial.to_string()).join(if live { "live.jpg" } else { "still.jpg" });
    let mut file = regular_beneath(&directory(frames)?, &path)?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    Ok(bytes)
}

pub(super) fn directory(path: &Path) -> io::Result<File> {
    Ok(File::from(open(path, OFlags::RDONLY | OFlags::CLOEXEC | OFlags::DIRECTORY | OFlags::NOFOLLOW, Mode::empty())?))
}

pub(super) fn directory_beneath(root: &File, rel: &Path) -> io::Result<File> {
    Ok(File::from(openat2(
        root, rel, OFlags::RDONLY | OFlags::CLOEXEC | OFlags::DIRECTORY,
        Mode::empty(), ResolveFlags::BENEATH | ResolveFlags::NO_SYMLINKS,
    )?))
}

pub(super) fn regular_beneath(root: &File, rel: &Path) -> io::Result<File> {
    let file = File::from(openat2(
        root,
        rel,
        OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NONBLOCK,
        Mode::empty(),
        ResolveFlags::BENEATH | ResolveFlags::NO_SYMLINKS,
    )?);
    if !file.metadata()?.is_file() {
        return Err(io::ErrorKind::NotFound.into());
    }
    Ok(file)
}
