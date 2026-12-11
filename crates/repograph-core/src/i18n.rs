use std::{
    collections::HashMap,
    sync::{
        OnceLock,
        atomic::{AtomicU8, Ordering},
    },
};

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum Locale {
    En,
    ZhCn,
    ZhTw,
}

pub const LOCALES: [Locale; 3] = [Locale::En, Locale::ZhCn, Locale::ZhTw];

impl Locale {
    pub fn tag(self) -> &'static str {
        match self {
            Self::En => "en",
            Self::ZhCn => "zh-CN",
            Self::ZhTw => "zh-TW",
        }
    }

    pub fn parse(tag: &str) -> Option<Self> {
        let tag = tag.trim().split(['.', '@']).next()?.replace('_', "-").to_ascii_lowercase();
        if tag == "zh" || tag.starts_with("zh-") {
            let traditional = ["zh-tw", "zh-hk", "zh-mo", "zh-hant"]
                .iter()
                .any(|prefix| tag == *prefix || tag.starts_with(&format!("{prefix}-")));
            return Some(if traditional { Self::ZhTw } else { Self::ZhCn });
        }
        (tag == "en" || tag.starts_with("en-")).then_some(Self::En)
    }

    pub fn from_tags<'a>(tags: impl IntoIterator<Item = &'a str>) -> Self {
        tags.into_iter().find_map(Self::parse).unwrap_or(Self::En)
    }

    pub fn from_env() -> Self {
        let vars = ["REPOGRAPH_LANG", "LC_ALL", "LC_MESSAGES", "LANG"];
        let values: Vec<String> = vars
            .iter()
            .filter_map(|name| std::env::var(name).ok())
            .filter(|value| !value.trim().is_empty())
            .collect();
        Self::from_tags(values.iter().map(String::as_str))
    }

    fn index(self) -> u8 {
        match self {
            Self::En => 0,
            Self::ZhCn => 1,
            Self::ZhTw => 2,
        }
    }

    fn from_index(index: u8) -> Self {
        match index {
            0 => Self::En,
            1 => Self::ZhCn,
            _ => Self::ZhTw,
        }
    }
}

static CURRENT: AtomicU8 = AtomicU8::new(2);

pub fn set(locale: Locale) {
    CURRENT.store(locale.index(), Ordering::Relaxed);
}

pub fn current() -> Locale {
    Locale::from_index(CURRENT.load(Ordering::Relaxed))
}

#[derive(Clone, Debug, Eq, PartialEq, serde::Deserialize)]
#[serde(untagged)]
pub enum LocalizedText {
    Plain(String),
    Translated(Translations),
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Translations([Option<String>; 3]);

impl<'de> serde::Deserialize<'de> for Translations {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        use serde::de::Error;

        #[derive(serde::Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Fields {
            en: Option<String>,
            #[serde(rename = "zh-CN")]
            zh_cn: Option<String>,
            #[serde(rename = "zh-TW")]
            zh_tw: Option<String>,
        }

        let Fields { en, zh_cn, zh_tw } = Fields::deserialize(deserializer)?;
        let values = [en, zh_cn, zh_tw];
        if values.iter().all(Option::is_none) {
            return Err(D::Error::custom("expected at least one locale"));
        }
        Ok(Self(values))
    }
}

impl LocalizedText {
    pub fn get(&self) -> &str {
        self.get_in(current())
    }

    pub fn get_in(&self, locale: Locale) -> &str {
        match self {
            Self::Plain(value) => value,
            Self::Translated(values) => [locale, Locale::En, Locale::ZhTw, Locale::ZhCn]
                .into_iter()
                .find_map(|candidate| values.0[candidate.index() as usize].as_deref())
                .expect("at least one locale"),
        }
    }

    pub(crate) fn from_key(key: &str, args: &[(&str, String)]) -> Self {
        Self::Translated(Translations(LOCALES.map(|locale| Some(text_in(locale, key, args)))))
    }

    pub(crate) fn values(&self) -> impl Iterator<Item = &str> {
        let (plain, translations) = match self {
            Self::Plain(value) => (Some(value.as_str()), None),
            Self::Translated(values) => (None, Some(&values.0)),
        };
        plain.into_iter().chain(translations.into_iter().flatten().filter_map(Option::as_deref))
    }

    pub(crate) fn plain(&self) -> Option<&str> {
        match self {
            Self::Plain(value) => Some(value),
            Self::Translated(_) => None,
        }
    }

    pub(crate) fn source_value(&self) -> toml::Value {
        match self {
            Self::Plain(value) => toml::Value::String(value.clone()),
            Self::Translated(values) => toml::Value::Table(LOCALES.into_iter().zip(&values.0)
                .filter_map(|(locale, value)| Some((locale.tag().to_owned(), toml::Value::String(value.clone()?))))
                .collect()),
        }
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.values().all(str::is_empty)
    }
}

impl Default for LocalizedText {
    fn default() -> Self {
        Self::Plain(String::new())
    }
}

impl From<String> for LocalizedText {
    fn from(value: String) -> Self {
        Self::Plain(value)
    }
}

impl From<&str> for LocalizedText {
    fn from(value: &str) -> Self {
        value.to_owned().into()
    }
}

impl std::fmt::Display for LocalizedText {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(self.get())
    }
}

impl LocalizedText {
    fn serialize_in<S: serde::Serializer>(&self, locale: Locale, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.get_in(locale))
    }
}

impl serde::Serialize for LocalizedText {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.serialize_in(current(), serializer)
    }
}

macro_rules! namespaces {
    ($($name:literal),+ $(,)?) => {
        const SOURCES: &[(Locale, &str, &str)] = &[
            $(
                (Locale::En, $name, include_str!(concat!("../locales/en/", $name, ".toml"))),
                (Locale::ZhCn, $name, include_str!(concat!("../locales/zh-CN/", $name, ".toml"))),
                (Locale::ZhTw, $name, include_str!(concat!("../locales/zh-TW/", $name, ".toml"))),
            )+
        ];
    };
}

namespaces!("core", "config", "server", "cli");

type Catalog = HashMap<String, String>;

fn flatten(prefix: &str, table: &toml::Table, out: &mut Catalog) {
    for (key, value) in table {
        let path = if prefix.is_empty() { key.clone() } else { format!("{prefix}.{key}") };
        match value {
            toml::Value::String(text) => {
                assert!(out.insert(path.clone(), text.clone()).is_none(), "duplicate locale key {path}");
            }
            toml::Value::Table(inner) => flatten(&path, inner, out),
            other => panic!("locale entry {path} must be a string, found {}", other.type_str()),
        }
    }
}

pub fn catalog(locale: Locale) -> &'static Catalog {
    static CATALOGS: OnceLock<HashMap<Locale, Catalog>> = OnceLock::new();
    &CATALOGS.get_or_init(|| {
        let mut catalogs: HashMap<Locale, Catalog> = LOCALES.iter().map(|l| (*l, Catalog::new())).collect();
        for (locale, name, source) in SOURCES {
            let table: toml::Table = toml::from_str(source)
                .unwrap_or_else(|e| panic!("invalid {}/{name}.toml locale catalog: {e}", locale.tag()));
            flatten("", &table, catalogs.get_mut(locale).expect("known locale"));
        }
        catalogs
    })[&locale]
}

pub fn text_in(locale: Locale, key: &str, args: &[(&str, String)]) -> String {
    let template = [locale, Locale::En, Locale::ZhTw]
        .into_iter()
        .find_map(|candidate| catalog(candidate).get(key))
        .map(String::as_str)
        .unwrap_or(key);
    fill(template, args)
}

pub fn text(key: &str, args: &[(&str, String)]) -> String {
    text_in(current(), key, args)
}

fn fill(template: &str, args: &[(&str, String)]) -> String {
    let mut out = String::with_capacity(template.len());
    let mut rest = template;
    while let Some(start) = rest.find('{') {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        match after.find('}').map(|end| (&after[..end], end)) {
            Some((name, end)) if args.iter().any(|(key, _)| *key == name) => {
                let value = &args.iter().find(|(key, _)| *key == name).expect("checked").1;
                out.push_str(value);
                rest = &after[end + 1..];
            }
            _ => {
                out.push('{');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

pub fn placeholders(template: &str) -> Vec<&str> {
    let mut names = Vec::new();
    let mut rest = template;
    while let Some(start) = rest.find('{') {
        let after = &rest[start + 1..];
        let Some(end) = after.find('}') else { break };
        let name = &after[..end];
        if !name.is_empty() && name.chars().all(|c| c == '_' || c.is_ascii_alphanumeric()) {
            names.push(name);
        }
        rest = &after[end + 1..];
    }
    names.sort_unstable();
    names.dedup();
    names
}

#[macro_export]
macro_rules! tr {
    ($key:literal) => {
        $crate::i18n::text($key, &[])
    };
    ($key:literal, $($name:ident = $value:expr),+ $(,)?) => {
        $crate::i18n::text($key, &[$((stringify!($name), ($value).to_string())),+])
    };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_system_and_cookie_tags() {
        assert_eq!(Locale::parse("zh_TW.UTF-8"), Some(Locale::ZhTw));
        assert_eq!(Locale::parse("zh-Hant-HK"), Some(Locale::ZhTw));
        assert_eq!(Locale::parse("zh-HK"), Some(Locale::ZhTw));
        assert_eq!(Locale::parse("zh_CN.UTF-8"), Some(Locale::ZhCn));
        assert_eq!(Locale::parse("zh-Hans"), Some(Locale::ZhCn));
        assert_eq!(Locale::parse("zh"), Some(Locale::ZhCn));
        assert_eq!(Locale::parse("en_US.UTF-8"), Some(Locale::En));
        assert_eq!(Locale::parse("C"), None);
        assert_eq!(Locale::from_tags(["C", "fr_FR", "zh-TW"]), Locale::ZhTw);
        assert_eq!(Locale::from_tags(["fr_FR"]), Locale::En);
    }

    #[test]
    fn fills_named_placeholders_and_falls_back() {
        assert_eq!(fill("a {x} b {y} {z}", &[("x", "1".into()), ("y", "2".into())]), "a 1 b 2 {z}");
        assert_eq!(text_in(Locale::En, "missing.key", &[]), "missing.key");
        assert_eq!(placeholders("{b} x {a} {a} {not valid}"), vec!["a", "b"]);
    }

    #[test]
    fn localized_text_resolves_strings_and_locale_tables() {
        #[derive(serde::Deserialize)]
        struct Fixture { label: LocalizedText }

        let parse = |s| toml::from_str::<Fixture>(s).map(|f| f.label);
        let plain = parse(r#"label = "User label""#).unwrap();
        let full = parse(r#"label = { en = "Wireframe", zh-CN = "线框", zh-TW = "線框" }"#).unwrap();
        let english = parse(r#"label = { en = "Wireframe", zh-CN = "线框" }"#).unwrap();
        let traditional = parse(r#"label = { zh-TW = "線框", zh-CN = "线框" }"#).unwrap();
        let simplified = parse(r#"label = { zh-CN = "线框" }"#).unwrap();
        for locale in LOCALES {
            assert_eq!(plain.get_in(locale), "User label");
        }
        for (locale, expected) in [(Locale::En, "Wireframe"), (Locale::ZhCn, "线框"), (Locale::ZhTw, "線框")] {
            assert_eq!(full.get_in(locale), expected);
            let mut json = Vec::new();
            full.serialize_in(locale, &mut serde_json::Serializer::new(&mut json)).unwrap();
            assert_eq!(serde_json::from_slice::<String>(&json).unwrap(), expected);
        }
        assert_eq!(english.get_in(Locale::ZhTw), "Wireframe");
        assert_eq!(traditional.get_in(Locale::En), "線框");
        assert_eq!(simplified.get_in(Locale::En), "线框");
        assert_ne!(simplified, LocalizedText::from("线框"));
        assert_eq!(serde_json::to_value(&full).unwrap(), full.get_in(current()));
        for invalid in [r#"label = {}"#, r#"label = { en = "OK", fr = "Non" }"#, r#"label = { zh-cn = "线框" }"#] {
            assert!(parse(invalid).is_err(), "{invalid}");
        }
    }
}
