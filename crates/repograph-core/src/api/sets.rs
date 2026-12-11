use super::*;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use serde::ser::Error as _;

fn presented_info(info: &SetInfo, locale: crate::i18n::Locale) -> Result<serde_json::Value, serde_json::Error> {
    let mut value = serde_json::to_value(info)?;
    value["reason"] = crate::sets::reason_in(info, locale).into();
    Ok(value)
}

fn presented_set(set: &AssetSet, locale: crate::i18n::Locale) -> Result<serde_json::Value, serde_json::Error> {
    let mut value = serde_json::to_value(set)?;
    value["reason"] = crate::sets::reason_in(&set.info, locale).into();
    Ok(value)
}

fn serialize_info<S: serde::Serializer>(info: &&SetInfo, serializer: S) -> Result<S::Ok, S::Error> {
    presented_info(info, crate::i18n::current()).map_err(S::Error::custom)?.serialize(serializer)
}

fn serialize_set<S: serde::Serializer>(set: &&AssetSet, serializer: S) -> Result<S::Ok, S::Error> {
    presented_set(set, crate::i18n::current()).map_err(S::Error::custom)?.serialize(serializer)
}

pub(crate) struct SetsInLocale<'a> {
    pub sets: &'a BTreeMap<String, AssetSet>,
    pub locale: crate::i18n::Locale,
}

impl Serialize for SetsInLocale<'_> {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeMap;
        let mut map = serializer.serialize_map(Some(self.sets.len()))?;
        for (id, set) in self.sets {
            map.serialize_entry(id, &presented_set(set, self.locale).map_err(S::Error::custom)?)?;
        }
        map.end()
    }
}


#[derive(Debug, Deserialize, Serialize)]
pub struct SetInfo {
    pub id: String,
    pub title: String,
    pub state: SetState,
    pub category: Option<String>,
    pub note: String,
    pub reason: String,
    pub confidence: Option<f64>,
    pub by: String,
    pub created_at: String,
    pub updated_at: String,
}
#[derive(Debug, Deserialize, Serialize)]
pub struct AssetSet {
    #[serde(flatten)]
    pub info: SetInfo,
    pub members: Vec<String>,
    pub cover: Option<String>,
    pub roles: BTreeMap<String, SetRole>,
}

#[derive(Clone, Copy, Default)]
pub struct MediaKinds(u8);
impl MediaKinds {
    pub(crate) fn add(&mut self, kind: FileKind) {
        self.0 |= 1 << kind as u8;
    }
}
impl Serialize for MediaKinds {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.collect_seq(
            [
                FileKind::Image,
                FileKind::Model,
                FileKind::Video,
                FileKind::Audio,
            ]
            .into_iter()
            .filter(|k| self.0 & (1 << *k as u8) != 0),
        )
    }
}
fn previews<S: serde::Serializer>(paths: &[Option<&str>; 3], s: S) -> Result<S::Ok, S::Error> {
    s.collect_seq(paths.iter().flatten())
}
#[derive(Serialize)]
pub struct SetRef<'a> {
    pub id: &'a str,
    pub title: &'a str,
    pub state: SetState,
    pub role: &'a str,
    pub size: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub matching_size: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub matching_members: Option<Vec<&'a str>>,
    #[serde(serialize_with = "previews")]
    pub previews: [Option<&'a str>; 3],
    pub kinds: MediaKinds,
}
#[derive(Serialize)]
pub struct SetSummary<'a> {
    #[serde(flatten, serialize_with = "serialize_info")]
    pub info: &'a SetInfo,
    pub cover: &'a str,
    pub size: usize,
    pub kinds: MediaKinds,
}
#[derive(Serialize)]
pub struct SetList<'a> {
    pub revision: &'a str,
    pub items: Vec<SetSummary<'a>>,
}
#[derive(Serialize)]
pub struct SetDetail<'a> {
    #[serde(flatten, serialize_with = "serialize_set")]
    pub set: &'a AssetSet,
    pub revision: &'a str,
    pub cover_path: &'a str,
    pub items: Vec<SetMember<'a>>,
    pub missing: Vec<&'a str>,
}
#[derive(Serialize)]
pub struct SetMember<'a> {
    #[serde(flatten)]
    pub item: AssetItem<'a>,
    pub role: &'a str,
}
#[derive(Serialize)]
pub struct SetSimilar<'a> {
    pub revision: &'a str,
    pub ready: bool,
    pub items: Vec<SimilarItem<'a>>,
}
#[derive(Serialize)]
pub struct SimilarItem<'a> {
    #[serde(flatten)]
    pub item: AssetItem<'a>,
    pub source: SimilarSource,
    pub distance: Option<u32>,
    #[serde(rename = "match")]
    pub member: &'a str,
}
#[derive(Serialize)]
pub struct FolderSetPreview<'a> {
    pub revision: &'a str,
    pub folder: &'a str,
    pub suggested_title: String,
    pub subject_folder: bool,
    pub items: Vec<AssetItem<'a>>,
}
#[derive(Serialize)]
pub struct SetCandidateReview<'a> {
    pub revision: &'a str,
    pub ready: bool,
    pub items: Vec<SetCandidateGroup<'a>>,
}
#[derive(Serialize)]
pub struct SetCandidateGroup<'a> {
    pub key: String,
    pub title: String,
    pub clues: Vec<String>,
    pub members: Vec<SetCandidateMember<'a>>,
}
#[derive(Serialize)]
pub struct SetCandidateMember<'a> {
    pub path: &'a str,
    pub kind: FileKind,
    pub mtime: String,
    pub size: u64,
}
#[derive(Deserialize)]
pub struct SetCandidateDismissalInput {
    pub key: String,
    pub dismissed: bool,
}
#[derive(Deserialize)]
pub struct SetCreateInput {
    pub title: String,
    pub paths: Vec<String>,
    pub category: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StackItem {
    Path(String),
    Set(String),
}
#[derive(Deserialize)]
pub struct SetStackInput {
    pub source: StackItem,
    pub target: StackItem,
}
#[derive(Serialize)]
pub struct SetStackResult<'a> {
    pub id: &'a str,
    pub title: &'a str,
    pub size: usize,
}
#[derive(Default, Deserialize)]
#[serde(default)]
pub struct SetPatch {
    pub title: Change<String>,
    pub category: Change<Option<String>>,
    pub cover: Change<Option<String>>,
    pub note: Change<String>,
    pub roles: BTreeMap<String, Option<SetRole>>,
    pub add: Vec<String>,
    pub remove: Vec<String>,
}
#[derive(Default, Deserialize)]
#[serde(default)]
pub struct SetConfirmInput {
    pub category: Change<Option<String>>,
}
#[derive(Deserialize)]
pub struct SetProposalSubmission {
    pub items: Vec<serde_json::Value>,
}
#[derive(Default, Serialize)]
pub struct SetProposalResult {
    pub written: usize,
    pub rejected: Vec<SetRejection>,
}
#[derive(Serialize)]
pub struct SetRejection {
    pub index: usize,
    pub error: String,
}
#[derive(Serialize)]
pub struct SetCandidateBatch<'a> {
    pub taxonomy: &'a [Node],
    pub guide: &'a str,
    pub items: Vec<SetCandidate<'a>>,
}
#[derive(Serialize)]
pub struct SetCandidate<'a> {
    pub key: String,
    pub paths: Vec<&'a str>,
    pub clues: Vec<String>,
}
