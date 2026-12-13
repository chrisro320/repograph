use super::FileKind;
use serde::Serialize;
#[derive(Clone, Debug, Serialize)]
pub struct CommitBrief {
    pub sha: String,
    pub short: String,
    pub author: String,
    pub date: String,
    pub subject: String,
}
#[derive(Debug, Serialize)]
pub struct GitSummary {
    pub branch: Option<String>,
    pub upstream: Option<String>,
    pub ahead: usize,
    pub behind: usize,
    pub head: Option<CommitBrief>,
    pub changed: usize,
    pub untracked: usize,
}
#[derive(Debug, Serialize)]
pub struct ChangeEntry {
    pub path: String,
    pub old_path: Option<String>,
    pub status: &'static str,
    pub staged: bool,
    pub kind: FileKind,
}
#[derive(Clone, Debug, Serialize)]
pub struct LogEntry {
    #[serde(flatten)]
    pub brief: CommitBrief,
    pub files_changed: usize,
    pub insertions: u64,
    pub deletions: u64,
}
#[derive(Clone, Debug, Serialize)]
pub struct GitLog {
    pub commits: Vec<GitLogEntry>,
    pub has_more: bool,
    pub branches: Vec<String>,
    pub lanes: Option<Vec<Option<String>>>,
}
#[derive(Clone, Debug, Serialize)]
pub struct GitLogEntry {
    #[serde(flatten)]
    pub entry: LogEntry,
    pub parents: Vec<String>,
    pub body_preview: String,
    pub decorations: String,
    pub sample_paths: Vec<String>,
    pub cached_summary: Option<String>,
}
#[derive(Clone, Debug, Serialize)]
pub struct CommitFile {
    pub path: String,
    pub old_path: Option<String>,
    pub status: &'static str,
    pub additions: Option<u64>,
    pub deletions: Option<u64>,
    pub binary: bool,
    pub kind: FileKind,
}
#[derive(Clone, Debug, Serialize)]
pub struct CommitDetail {
    #[serde(flatten)]
    pub entry: LogEntry,
    pub body: String,
    pub parents: Vec<String>,
    pub files: Vec<CommitFile>,
}
#[derive(Debug, Serialize)]
pub struct CommitPatch {
    pub text: String,
    pub truncated: bool,
}
#[derive(Debug, Serialize)]
pub struct DiffSide {
    pub rev: String,
    pub path: String,
}
#[derive(Debug, Serialize)]
pub struct FileDiff {
    pub path: String,
    pub rev: String,
    pub kind: FileKind,
    pub binary: bool,
    pub before: Option<DiffSide>,
    pub after: Option<DiffSide>,
    pub diff: String,
    pub truncated: bool,
}
