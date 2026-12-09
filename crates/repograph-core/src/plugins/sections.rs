use crate::error::invalid;
use anyhow::Result;
use serde::{Deserialize, Serialize};

use super::manifest::text;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum JudgeModality { Image, Text, Structured }

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct JudgeSection {
    pub modalities: Option<Vec<JudgeModality>>,
    #[serde(default)]
    pub supports_batch: bool,
    #[serde(default)]
    pub supports_rehome: bool,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ExtractorOutput { Text, Facets, Refs, Symbols, Schema }

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ExtractorSection {
    pub extensions: Vec<String>,
    pub outputs: Vec<ExtractorOutput>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub context: Vec<String>,
    pub max_file_mb: Option<u16>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RenderMode { RasterFrame, PagedFrames, TableGrid, Waveform, StructuredDiff }

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct PreviewerSection {
    pub extensions: Vec<String>,
    pub render_modes: Vec<RenderMode>,
    #[serde(default)]
    pub supports_poster: bool,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum MountPoint { FileDetail, ReviewDrawer, UnitDetail, Overview }

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct PanelSection {
    pub mount_points: Vec<MountPoint>,
    pub title: String,
    pub icon: String,
    #[serde(default)]
    pub match_extensions: Vec<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CheckCategory { Contracts, Assets, Localization, Accessibility, Architecture, Security, Hardware, DataQuality }

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct CheckSection {
    pub suite_label: String,
    pub categories: Vec<CheckCategory>,
    #[serde(default)]
    pub sarif_compatible: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct FileAction {
    pub id: String,
    pub label: String,
    pub accepts_extensions: Vec<String>,
    #[serde(default)]
    pub multi_select: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct FileActionSection { pub actions: Vec<FileAction> }

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ImporterSourceKind { LocalDir, ArchiveFile, StructuredBundle, RemoteApi }

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ImporterSection {
    pub label: String,
    pub source_kinds: Vec<ImporterSourceKind>,
    #[serde(default)]
    pub records_lineage: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorkbenchSection {
    pub nav_label: String,
    pub nav_icon: String,
    pub view_noun: String,
    pub slot_noun: String,
    pub empty_hint: String,
    pub accepts_kinds: Vec<String>,
    pub capabilities: Vec<String>,
    pub idle_timeout_sec: Option<u16>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct AssistantSection {
    pub label: String,
    pub idle_timeout_sec: Option<u16>,
}

fn nonempty_text_list(values: &[String]) -> bool {
    !values.is_empty() && values.iter().all(|v| text(v))
}

fn icon(value: &str) -> bool {
    matches!(value, "gamepad" | "layers" | "scissors" | "cube" | "monitor" | "wand" | "file-code" | "table" | "shield-check" | "cpu" | "sliders" | "sparkles" | "git-branch" | "workflow" | "waveform" | "book-open")
}

pub(super) trait ValidateSection {
    fn validate(&self) -> Result<()>;
}

impl ValidateSection for JudgeSection {
    fn validate(&self) -> Result<()> {
        if self.modalities.as_ref().is_some_and(Vec::is_empty) {
            return Err(invalid("判讀設定至少要列出一種可處理的內容類型。"));
        }
        Ok(())
    }
}

impl ValidateSection for ExtractorSection {
    fn validate(&self) -> Result<()> {
        if !nonempty_text_list(&self.extensions) || self.outputs.is_empty() {
            return Err(invalid("擷取設定至少要列出一種副檔名和一種輸出類型。"));
        }
        if self.max_file_mb.is_some_and(|n| !(1..=512).contains(&n)) {
            return Err(invalid("擷取的檔案大小上限必須介於 1 到 512 MB。"));
        }
        self.context_matcher()?;
        Ok(())
    }
}

impl ExtractorSection {
    pub(crate) fn context_matcher(&self) -> Result<globset::GlobSet> {
        let mut set = globset::GlobSetBuilder::new();
        for pattern in &self.context {
            if !text(pattern) { return Err(invalid("擷取設定的路徑樣式不可空白。")); }
            set.add(globset::GlobBuilder::new(pattern).literal_separator(true).build()
                .map_err(|e| invalid(format!("擷取設定的路徑樣式無效：{e}")))?);
        }
        set.build().map_err(|e| invalid(format!("擷取設定的路徑樣式無效：{e}")))
    }
}

impl ValidateSection for PreviewerSection {
    fn validate(&self) -> Result<()> {
        if !nonempty_text_list(&self.extensions) || self.render_modes.is_empty() {
            return Err(invalid("預覽設定至少要列出一種副檔名和一種呈現方式。"));
        }
        Ok(())
    }
}

impl ValidateSection for PanelSection {
    fn validate(&self) -> Result<()> {
        if self.mount_points.is_empty() || !text(&self.title) || !icon(&self.icon) || !self.match_extensions.iter().all(|v| text(v)) {
            return Err(invalid("請填寫面板標題、顯示位置、主程式支援的圖示，以及適用的副檔名。"));
        }
        Ok(())
    }
}

impl ValidateSection for CheckSection {
    fn validate(&self) -> Result<()> {
        if !text(&self.suite_label) || self.categories.is_empty() {
            return Err(invalid("請填寫健檢名稱，並至少列出一種健檢類別。"));
        }
        Ok(())
    }
}

impl ValidateSection for FileActionSection {
    fn validate(&self) -> Result<()> {
        if self.actions.is_empty() || self.actions.iter().enumerate().any(|(i, a)| {
            !text(&a.id) || !text(&a.label) || !nonempty_text_list(&a.accepts_extensions)
                || self.actions[..i].iter().any(|prior| prior.id == a.id)
        }) {
            return Err(invalid("請列出檔案動作，並為每項填寫不同的識別碼、名稱和適用的副檔名。"));
        }
        Ok(())
    }
}

impl ValidateSection for ImporterSection {
    fn validate(&self) -> Result<()> {
        if !text(&self.label) || self.source_kinds.is_empty() {
            return Err(invalid("請填寫匯入功能的名稱，並至少列出一種來源類型。"));
        }
        Ok(())
    }
}

impl ValidateSection for WorkbenchSection {
    fn validate(&self) -> Result<()> {
        if ![&self.nav_label, &self.view_noun, &self.slot_noun, &self.empty_hint].into_iter().all(|v| text(v))
            || !icon(&self.nav_icon) || !nonempty_text_list(&self.accepts_kinds) || !nonempty_text_list(&self.capabilities)
        {
            return Err(invalid("請填寫工作臺的標籤、主程式支援的圖示、檢視與槽位名稱、空白提示，以及接受的檔案類型和能力。"));
        }
        if self.idle_timeout_sec.is_some_and(|n| !(30..=3600).contains(&n)) {
            return Err(invalid("工作臺的閒置時間上限必須介於 30 到 3600 秒。"));
        }
        Ok(())
    }
}

impl ValidateSection for AssistantSection {
    fn validate(&self) -> Result<()> {
        if !text(&self.label) || self.label.chars().count() > 24 {
            return Err(invalid("請填寫助理名稱，最多 24 個字。"));
        }
        if self.idle_timeout_sec.is_some_and(|n| !(60..=3600).contains(&n)) {
            return Err(invalid("助理的閒置時間上限必須介於 60 到 3600 秒。"));
        }
        Ok(())
    }
}
