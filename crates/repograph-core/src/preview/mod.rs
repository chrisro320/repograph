mod files;
mod lookup;
mod settings;
mod swap_disk;
mod swaps;
mod workspace;
#[cfg(test)]
mod swap_tests;

pub use files::{PreparedTrial, TrialFiles, read_frame};
pub use lookup::{LookupTarget, OUTSIDE_PROJECT, PreviewCandidateList, PreviewProject, PreviewScenes};
pub use settings::EnabledPreviewers;
pub use swaps::{PreviewSwap, PreviewSwapList, SwapCommit, list_swaps, undo_swap};
pub use workspace::{Scene, cache_directory};

use crate::paths::normalize;
use serde::{Deserialize, Serialize};

#[derive(Deserialize, Serialize)]
pub struct PreviewRequirement {
    pub id: String,
    pub label: String,
    pub ok: bool,
    pub fix: Option<String>,
}

#[derive(Deserialize, Serialize)]
pub struct PreviewerDescription {
    pub protocol: u32,
    pub label: String,
    pub root_marker: String,
    pub scene_extensions: Vec<String>,
    pub target_extensions: Vec<String>,
    pub keep: Vec<String>,
    pub requirements: Vec<PreviewRequirement>,
    pub width: u32,
    pub height: u32,
}

impl PreviewerDescription {
    pub fn valid(&self) -> bool {
        self.protocol == 1
            && relative(&self.root_marker)
            && !self.root_marker.contains('/')
            && self.keep.iter().all(|dir| relative(dir))
            && self.width > 0
            && self.height > 0
    }
}

fn relative(path: &str) -> bool {
    !path.is_empty() && normalize(path).is_ok_and(|rel| rel == path) && !skipped(path.as_ref())
}

fn skipped(path: &std::path::Path) -> bool {
    path.iter().any(|part| part == ".git" || part == ".repograph")
}

#[derive(Serialize)]
pub struct PreviewerInfo {
    pub id: String,
    pub enabled: bool,
    pub description: Option<PreviewerDescription>,
    pub error: Option<String>,
}

#[derive(Serialize)]
pub struct PreviewStatus {
    pub previewers: Vec<PreviewerInfo>,
    pub read_only: bool,
}

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PreviewRunState {
    Importing,
    Loading,
    Ready,
    Failed,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PreviewCandidateState {
    Untried,
    Ready,
    Failed,
}

#[derive(Clone, Serialize)]
pub struct PreviewCandidate {
    pub key: String,
    pub path: String,
    pub sha256: String,
    pub state: PreviewCandidateState,
    pub message: Option<String>,
    pub still_trial: Option<u64>,
}

#[derive(Clone, Serialize, PartialEq, Eq)]
pub struct PreviewRun {
    pub trial: u64,
    pub key: String,
    pub state: PreviewRunState,
    pub message: Option<String>,
}

#[derive(Clone, Default, Serialize)]
pub struct PreviewOriginal {
    pub sha256: Option<String>,
    pub still_trial: Option<u64>,
}

#[derive(Clone, Serialize)]
pub struct PreviewShown {
    pub trial: u64,
    pub key: String,
}

#[derive(Clone, Serialize)]
pub struct PreviewSession {
    pub id: String,
    pub version: u64,
    pub previewer: String,
    pub label: String,
    pub scene: String,
    pub root: String,
    pub target_extensions: Vec<String>,
    pub target: Option<String>,
    pub width: u32,
    pub height: u32,
    pub original: PreviewOriginal,
    pub candidates: Vec<PreviewCandidate>,
    pub current: PreviewRun,
    pub shown: Option<PreviewShown>,
    pub applicable: bool,
    pub fatal: Option<String>,
    pub read_only: bool,
}

fn extension(path: &str) -> &str {
    std::path::Path::new(path).extension().and_then(std::ffi::OsStr::to_str).unwrap_or("")
}

fn matches_extension(extension: &str, allowed: &[String]) -> bool {
    !extension.is_empty() && allowed.iter().any(|value| value.trim_start_matches('.').eq_ignore_ascii_case(extension))
}

#[cfg(test)]
mod tests;
