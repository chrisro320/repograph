use super::{FileKind, JobState, Ref, ZoneRole};
use serde::Serialize;
use std::sync::Arc;
#[derive(Clone, Debug, Serialize)]
pub struct Progress {
    pub state: JobState,
    pub done: usize,
    pub total: usize,
    pub error: Option<String>,
}
#[derive(Debug, Serialize)]
pub struct SizeEntry {
    pub path: Arc<str>,
    pub bytes: u64,
    pub files: usize,
    pub zone: Option<String>,
    pub role: Option<ZoneRole>,
    pub noise: bool,
}
#[derive(Debug, Serialize)]
pub struct SpaceEntry {
    #[serde(flatten)]
    pub size: SizeEntry,
    pub directory: bool,
    pub managed_media: bool,
}
#[derive(Debug, Serialize)]
pub struct SpaceLevel {
    pub path: String,
    pub children: Vec<SpaceEntry>,
    pub noise_files: usize,
}
#[derive(Debug, Serialize)]
pub struct Orphan {
    pub path: Arc<str>,
    pub size: u64,
    pub kind: FileKind,
    pub zone: Option<String>,
    pub role: Option<ZoneRole>,
    pub via_dir: usize,
    pub ephemeral_refs: usize,
    pub noise: bool,
}
#[derive(Debug, Serialize)]
pub struct FormatMismatch {
    pub path: Arc<str>,
    pub ext: String,
    pub detected: &'static str,
    pub size: u64,
    pub zone: Option<String>,
    pub noise: bool,
}
#[derive(Debug, Serialize)]
pub struct NamingViolation {
    pub path: Arc<str>,
    pub zone: String,
    pub rule: String,
}
#[derive(Debug, Serialize)]
pub struct DuplicateGroup {
    pub hash: String,
    pub size: u64,
    pub paths: Vec<Arc<str>>,
    pub wasted: u64,
    pub noise: bool,
}

#[derive(Debug, Default, Serialize)]
pub struct RefScope {
    pub analysed: Vec<AnalysedSource>,
    pub skipped: Vec<SkippedSource>,
}
#[derive(Debug, Serialize)]
pub struct AnalysedSource {
    pub ext: String,
    pub files: usize,
}
#[derive(Debug, Serialize)]
pub struct SkippedSource {
    pub ext: String,
    pub files: usize,
    pub reason: RefSkipReason,
}
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RefSkipReason {
    Extension,
    TooLarge,
}

#[derive(Clone, Serialize)]
pub struct Hygiene {
    pub state: JobState,
    pub progress: Progress,
    pub hotspots: Arc<Vec<SizeEntry>>,
    pub duplicates: Arc<Vec<DuplicateGroup>>,
    pub duplicate_wasted_bytes: u64,
    pub orphans: Arc<Vec<Orphan>>,
    pub broken: Arc<Vec<BrokenRef>>,
    pub naming_enabled: bool,
    pub naming: Arc<Vec<NamingViolation>>,
    pub format_mismatches: Arc<Vec<FormatMismatch>>,
    pub ref_scope: Arc<RefScope>,
}
impl Default for Hygiene {
    fn default() -> Self {
        Self::with_ref_scope(Arc::default())
    }
}
impl Hygiene {
    pub(crate) fn with_ref_scope(ref_scope: Arc<RefScope>) -> Self {
        Self {
            state: JobState::Pending,
            progress: Progress {
                state: JobState::Pending,
                done: 0,
                total: 0,
                error: None,
            },
            hotspots: Arc::default(),
            duplicates: Arc::default(),
            duplicate_wasted_bytes: 0,
            orphans: Arc::default(),
            broken: Arc::default(),
            naming_enabled: false,
            naming: Arc::default(),
            format_mismatches: Arc::default(),
            ref_scope,
        }
    }
}

#[derive(Debug, Serialize)]
pub struct BrokenRef {
    #[serde(flatten)]
    pub reference: Ref,
    pub source_zone: Option<String>,
    pub source_noise: bool,
}
impl std::ops::Deref for BrokenRef {
    type Target = Ref;
    fn deref(&self) -> &Ref {
        &self.reference
    }
}
