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
}
