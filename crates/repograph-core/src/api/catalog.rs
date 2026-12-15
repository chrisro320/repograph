use super::*;
use serde::{Deserialize, Serialize};
use std::{collections::{BTreeMap, BTreeSet}, time::SystemTime};
#[derive(Serialize)]
pub struct UndoResult {
    pub revision: String,
    pub files: bool,
}
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RenameAssetInput {
    pub path: String,
    pub name: String,
}
#[derive(Serialize)]
pub struct RenameAssetResult {
    pub path: String,
    pub broken_refs: usize,
}
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub struct Provenance {
    pub tool: String,
    pub model: String,
    pub prompt: String,
    pub seed: String,
    pub ref_ids: String,
    pub human_edit_note: String,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct AssetMeta {
    pub sha256: Option<crate::scan::ContentHash>,
    pub status_sha256: Option<crate::scan::ContentHash>,
    pub status: EffectiveStatus,
    pub category: Option<String>,
    pub category_source: Option<CatalogSource>,
    pub fields: Fields,
    pub suggestion: Option<Suggestion>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub second_opinion: Option<SecondOpinion>,
    pub review_note: String,
    pub tags: Vec<String>,
    pub cleanup: Option<Cleanup>,
    pub provenance: Option<Provenance>,
    pub updated_at: String,
}
impl Default for AssetMeta {
    fn default() -> Self {
        Self {
            sha256: None,
            status_sha256: None,
            status: EffectiveStatus::Unreviewed,
            category: None,
            category_source: None,
            fields: Fields::new(),
            suggestion: None,
            second_opinion: None,
            review_note: String::new(),
            tags: Vec::new(),
            cleanup: None,
            provenance: None,
            updated_at: timestamp(SystemTime::now()),
        }
    }
}
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
pub struct DocMeta {
    pub sha256: Option<crate::scan::ContentHash>,
    pub category: Option<String>,
    pub category_source: Option<CatalogSource>,
    pub maturity: Option<Maturity>,
    pub maturity_source: Option<CatalogSource>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub replaced_by: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub drift_ack: Option<String>,
    pub note: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub second_opinion: Option<SecondOpinion>,
    pub suggestion: Option<Suggestion>,
    pub updated_at: String,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct PlannedEntry {
    pub id: String,
    pub title: String,
    pub category: Option<String>,
    pub target_path: String,
    pub used_in_hint: String,
    pub prompt_brief: String,
    pub priority: Priority,
    pub status: AssetStatus,
    pub note: String,
    pub created_at: String,
    pub updated_at: String,
}
#[derive(Debug, Deserialize)]
pub struct PlannedInput {
    pub title: String,
    pub category: Option<String>,
    pub target_path: String,
    #[serde(default)]
    pub used_in_hint: String,
    #[serde(default)]
    pub prompt_brief: String,
    #[serde(default = "normal")]
    pub priority: Priority,
    #[serde(default)]
    pub note: String,
}
fn normal() -> Priority {
    Priority::Normal
}
#[derive(Debug, Deserialize, Serialize)]
pub struct CatalogFile {
    pub version: u8,
    pub planned: Vec<PlannedEntry>,
    pub assets: BTreeMap<String, AssetMeta>,
    pub docs: BTreeMap<String, DocMeta>,
    pub sets: BTreeMap<String, AssetSet>,
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub dismissed_folder_sets: BTreeSet<String>,
}
impl Default for CatalogFile {
    fn default() -> Self {
        Self {
            version: 3,
            planned: Vec::new(),
            assets: BTreeMap::new(),
            docs: BTreeMap::new(),
            sets: BTreeMap::new(),
            dismissed_folder_sets: BTreeSet::new(),
        }
    }
}

#[derive(Serialize)]
pub struct PlannedItem<'a> {
    #[serde(flatten)]
    pub entry: &'a PlannedEntry,
    pub fulfilled: bool,
}
pub struct CatalogListing<'a> {
    pub version: u8,
    pub planned: Vec<PlannedItem<'a>>,
    pub assets: BTreeMap<&'a str, &'a AssetMeta>,
    pub docs: &'a BTreeMap<String, DocMeta>,
    pub sets: &'a BTreeMap<String, AssetSet>,
}

#[derive(Serialize)]
struct CatalogListingInLocale<'a, 'b> {
    version: u8,
    planned: &'a [PlannedItem<'b>],
    assets: &'a BTreeMap<&'b str, &'b AssetMeta>,
    docs: &'b BTreeMap<String, DocMeta>,
    sets: super::sets::SetsInLocale<'b>,
}

impl<'a> CatalogListing<'a> {
    fn in_locale(&self, locale: crate::i18n::Locale) -> CatalogListingInLocale<'_, 'a> {
        CatalogListingInLocale {
            version: self.version,
            planned: &self.planned,
            assets: &self.assets,
            docs: self.docs,
            sets: super::sets::SetsInLocale { sets: self.sets, locale },
        }
    }
}

impl Serialize for CatalogListing<'_> {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.in_locale(crate::i18n::current()).serialize(serializer)
    }
}
#[derive(Debug, Default)]
pub enum Change<T> {
    #[default]
    Keep,
    Set(T),
}
impl<'de, T: Deserialize<'de>> Deserialize<'de> for Change<T> {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        T::deserialize(d).map(Self::Set)
    }
}
impl<T: PartialEq + Clone> Change<T> {
    pub(crate) fn apply(&self, to: &mut T) -> bool {
        if let Self::Set(v) = self
            && to != v
        {
            to.clone_from(v);
            return true;
        }
        false
    }
}
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct PlannedPatch {
    pub title: Change<String>,
    pub category: Change<Option<String>>,
    pub target_path: Change<String>,
    pub used_in_hint: Change<String>,
    pub prompt_brief: Change<String>,
    pub priority: Change<Priority>,
    pub status: Change<AssetStatus>,
    pub note: Change<String>,
}
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct AssetMetaPatch {
    pub status: Change<AssetStatus>,
    pub category: Change<Option<String>>,
    pub review_note: Change<String>,
    pub tags: Change<Vec<String>>,
    pub cleanup: Change<Option<Cleanup>>,
    pub provenance: Change<Option<Provenance>>,
    pub fields: BTreeMap<String, Option<FieldValue>>,
    pub allow_protected: bool,
}
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct DocMetaPatch {
    pub category: Change<Option<String>>,
    pub maturity: Change<Option<Maturity>>,
    pub replaced_by: Change<Option<String>>,
    #[serde(skip_deserializing)]
    pub drift_ack: Change<Option<String>>,
    pub note: Change<String>,
}
#[derive(Serialize)]
pub struct WriteResult<T, R = String> {
    pub revision: R,
    pub item: T,
}
#[derive(Serialize)]
pub struct PlannedList<'a> {
    pub revision: String,
    pub items: Vec<PlannedItem<'a>>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::i18n::Locale;

    #[test]
    fn catalog_listing_renders_clues_without_changing_persisted_codes() {
        let code = r#"repograph:clues:[{"key":"sets.clue_same_stem","args":[["key","hero"]]}]"#;
        let mut catalog = CatalogFile::default();
        catalog.sets.insert("s1".into(), AssetSet {
            info: SetInfo {
                id: "s1".into(),
                title: "Hero".into(),
                state: SetState::Proposed,
                category: None,
                note: String::new(),
                reason: code.into(),
                confidence: None,
                by: "rule:subject-folder".into(),
                created_at: String::new(),
                updated_at: String::new(),
            },
            members: vec!["hero.png".into()],
            cover: None,
            roles: BTreeMap::new(),
        });
        let saved = serde_json::to_string(&catalog).unwrap();
        let mut restored: CatalogFile = serde_json::from_str(&saved).unwrap();
        assert_eq!(restored.sets["s1"].info.reason, code);
        let listing = CatalogListing {
            version: restored.version,
            planned: Vec::new(),
            assets: BTreeMap::new(),
            docs: &restored.docs,
            sets: &restored.sets,
        };
        let en = serde_json::to_value(listing.in_locale(Locale::En)).unwrap();
        let tw = serde_json::to_value(listing.in_locale(Locale::ZhTw)).unwrap();
        assert_eq!(en["sets"]["s1"]["reason"], "Same base filename: hero");
        assert_eq!(tw["sets"]["s1"]["reason"], "相同主檔名：hero");
        assert_eq!(restored.sets["s1"].info.reason, code);
        let info = &mut restored.sets.get_mut("s1").unwrap().info;
        info.reason = "相同主檔名：hero；主體資料夾：assets/hero".into();
        assert_eq!(crate::sets::reason_in(info, Locale::En), "Same base filename: hero; Subject folder: assets/hero");
        assert_eq!(crate::sets::reason_in(info, Locale::ZhTw), info.reason);
        info.reason = "unknown；legacy".into();
        assert_eq!(crate::sets::reason_in(info, Locale::En), info.reason);
    }
}
