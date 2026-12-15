use super::*;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
#[derive(Debug, Serialize)]
pub struct EvidenceRef {
    pub from: Arc<str>,
    pub line: usize,
    pub kind: RefKind,
    pub source: RefSource,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub origin: Option<Arc<crate::refs::extracted::Origin>>,
}
#[derive(Debug, Default, Serialize)]
pub struct RefEvidence {
    pub hard: Vec<EvidenceRef>,
    pub hard_total: usize,
    pub soft: Vec<EvidenceRef>,
    pub soft_total: usize,
    pub via_dir: usize,
}
#[derive(Serialize)]
pub struct CleanupCandidate {
    pub path: String,
    pub size: u64,
    pub kind: FileKind,
    pub zone: Option<String>,
    pub role: Option<ZoneRole>,
    pub git: Option<GitFileState>,
    pub sha256: String,
    pub risk: CleanupRisk,
    pub reasons: Vec<ProtectReason>,
    pub evidence: RefEvidence,
    pub notes: Vec<String>,
    pub sidecars: Vec<String>,
    pub duplicates: Vec<String>,
}
#[derive(Default, Serialize)]
pub struct CleanupPlan {
    pub items: Vec<CleanupCandidate>,
    pub bytes: u64,
    pub protected: usize,
}
#[derive(Default, Deserialize)]
pub struct ConfirmedItem {
    pub path: String,
    pub sha256: String,
    #[serde(default)]
    pub acknowledge_reasons: Vec<ProtectReason>,
    #[serde(default)]
    pub acknowledge_hard_refs: usize,
}
#[derive(Deserialize)]
pub struct CleanupApplyInput {
    pub items: Vec<ConfirmedItem>,
    pub reason: String,
}
#[derive(Deserialize)]
pub struct DiscardInput {
    pub paths: Vec<String>,
    pub reason: Option<String>,
}
#[derive(Serialize, Deserialize)]
pub struct TrashItem {
    pub path: String,
    pub size: u64,
    pub sha256: String,
    pub sidecars: Vec<String>,
    pub git: Option<GitFileState>,
    #[serde(default)]
    pub acknowledged_reasons: Vec<ProtectReason>,
}
#[derive(Serialize, Deserialize)]
pub struct TrashBatch {
    pub id: String,
    pub created_at: String,
    pub reason: String,
    pub items: Vec<TrashItem>,
    pub restored: Vec<String>,
    pub bytes: u64,
}
#[derive(Serialize)]
pub struct CleanupSkip {
    pub path: String,
    pub reason: SkipReason,
}
#[derive(Default, Serialize)]
pub struct CleanupApplyResult {
    pub batch: Option<TrashBatch>,
    pub skipped: Vec<CleanupSkip>,
}
#[derive(Default, Serialize)]
pub struct TrashList {
    pub batches: Vec<TrashBatch>,
    pub bytes: u64,
}
#[derive(Deserialize)]
pub struct RestoreInput {
    pub batch_id: String,
    pub paths: Option<Vec<String>>,
}
#[derive(Default, Serialize)]
pub struct RestoreResult {
    pub restored: Vec<String>,
    pub skipped: Vec<CleanupSkip>,
}
#[derive(Deserialize)]
pub struct PurgeInput {
    pub batch_id: String,
    pub confirm: String,
}
#[derive(Deserialize)]
pub struct BulkAssetPatch {
    pub paths: Vec<String>,
    pub patch: AssetMetaPatch,
}
#[derive(Serialize)]
pub struct RejectedAsset {
    pub path: String,
    pub zone: Option<String>,
    pub role: Option<ZoneRole>,
    pub reasons: Vec<ProtectReason>,
    pub evidence: RefEvidence,
}
#[derive(Default, Serialize)]
pub struct BulkAssetResult {
    pub updated: Vec<String>,
    pub rejected: Vec<RejectedAsset>,
}
