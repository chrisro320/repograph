use std::{fmt, str::FromStr};

use serde::{Deserialize, Serialize};

macro_rules! wire_enum {
    ($name:ident { $($variant:ident => $text:literal),+ $(,)? }) => {
        #[derive(Clone, Copy, Debug, Eq, Hash, PartialEq, Serialize, Deserialize)]
        pub enum $name { $(#[serde(rename = $text)] $variant),+ }
        impl $name { pub fn as_str(self)->&'static str {match self {$(Self::$variant=>$text),+}} }
        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(self.as_str())
            }
        }
        impl FromStr for $name {
            type Err = String;
            fn from_str(s: &str) -> Result<Self, String> {
                match s { $($text => Ok(Self::$variant),)+ _ => Err(format!("invalid {} {s:?}; expected one of {}", stringify!($name), [$($text),+].join(", "))) }
            }
        }
    }
}

wire_enum!(FileKind { Image => "image", Model => "model", Video => "video", Audio => "audio", Doc => "doc", Code => "code", Data => "data", Other => "other" });
wire_enum!(ZoneRole { Canonical => "canonical", Production => "production", Experiment => "experiment", Code => "code", Tool => "tool", Ephemeral => "ephemeral", Archive => "archive" });
wire_enum!(AgentPolicy { ReadFirst => "read_first", ReadOnDemand => "read_on_demand", WriteHere => "write_here", IgnoreByDefault => "ignore_by_default" });
wire_enum!(Scope { Assets => "assets", Docs => "docs" });
wire_enum!(Maturity { Discussing => "discussing", Settled => "settled", Archived => "archived" });
wire_enum!(CatalogSource { Human => "human", Agent => "agent" });
wire_enum!(SetState { Proposed => "proposed", Confirmed => "confirmed" });
wire_enum!(SetRole { Model => "model", Concept => "concept", Render => "render", Screenshot => "screenshot", Wireframe => "wireframe", Reference => "reference", Texture => "texture", Video => "video", Audio => "audio", Image => "image" });
wire_enum!(SimilarSource { SameFolder => "same_folder", Visual => "visual" });
wire_enum!(FieldType { Bool => "bool", Text => "text" });
wire_enum!(ConfigSource { Repo => "repo", External => "external", Inferred => "inferred" });
wire_enum!(GitFileState { Tracked => "tracked", Untracked => "untracked", Ignored => "ignored" });
wire_enum!(AssetStatus { Planned => "planned", Draft => "draft", InReview => "in_review", Approved => "approved", Rejected => "rejected", Archived => "archived" });

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub enum EffectiveStatus {
    #[serde(rename = "unreviewed")]
    Unreviewed,
    #[serde(untagged)]
    Status(AssetStatus),
}
impl EffectiveStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Unreviewed => "unreviewed",
            Self::Status(s) => s.as_str(),
        }
    }
}
impl fmt::Display for EffectiveStatus {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}
wire_enum!(Cleanup { ToClean => "to_clean", ToArchive => "to_archive" });
wire_enum!(Priority { High => "high", Normal => "normal", Low => "low" });
wire_enum!(JobState { Pending => "pending", Running => "running", Ready => "ready", Error => "error" });

pub fn timestamp(t: std::time::SystemTime) -> String {
    chrono::DateTime::<chrono::Utc>::from(t).to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ProtectReason {
    Used,
    Approved,
    ProtectedZone,
    Field(String),
}
impl fmt::Display for ProtectReason {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Used => f.write_str("used"),
            Self::Approved => f.write_str("approved"),
            Self::ProtectedZone => f.write_str("protected_zone"),
            Self::Field(id) => write!(f, "field:{id}"),
        }
    }
}
impl Serialize for ProtectReason {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.collect_str(self)
    }
}
impl<'de> Deserialize<'de> for ProtectReason {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let text = String::deserialize(d)?;
        Ok(match text.as_str() {
            "used" => Self::Used,
            "approved" => Self::Approved,
            "protected_zone" => Self::ProtectedZone,
            _ => match text.strip_prefix("field:") {
                Some(id) if !id.is_empty() => Self::Field(id.to_owned()),
                _ => return Err(serde::de::Error::custom(format!("invalid protection reason {text:?}"))),
            },
        })
    }
}
wire_enum!(CleanupRisk{Safe=>"safe",Review=>"review",Protected=>"protected"});
wire_enum!(SkipReason{Changed=>"changed",Protected=>"protected",Missing=>"missing",NotInBasket=>"not_in_basket",Occupied=>"occupied",MissingInTrash=>"missing_in_trash"});
