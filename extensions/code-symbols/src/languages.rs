use tree_sitter::Language;
use tree_sitter_tags::TagsConfiguration;

#[derive(Clone, Copy, Hash, Eq, PartialEq, Debug)]
pub enum Grammar { Rust, Ts, Tsx, Js, Python, Go, C, Cpp, CSharp, Java, Kotlin, Gd, Shader, Luau, Swift, Css, Html, Xml }

macro_rules! query { ($name:literal) => { include_str!(concat!("../queries/", $name, ".scm")) }; }

impl Grammar {
    pub fn for_ext(ext: &str) -> Option<Self> {
        use Grammar::*;
        Some(match ext {
            "rs" => Rust, "ts" | "mts" | "cts" => Ts, "tsx" => Tsx,
            "js" | "mjs" | "cjs" | "jsx" => Js, "py" | "pyi" => Python, "go" => Go,
            "c" => C, "h" | "cc" | "cpp" | "cxx" | "hpp" | "hh" | "hxx" => Cpp,
            "cs" => CSharp, "java" => Java, "kt" | "kts" => Kotlin, "gd" => Gd,
            "gdshader" | "gdshaderinc" => Shader, "luau" => Luau, "swift" => Swift,
            "css" => Css, "html" | "htm" => Html, "xml" => Xml, _ => return None,
        })
    }

    pub fn config(self) -> TagsConfiguration {
        use Grammar::*;
        let (language, parts): (Language, &[&str]) = match self {
            Rust => (tree_sitter_rust::LANGUAGE.into(), &[query!("rust"), tree_sitter_rust::TAGS_QUERY]),
            Ts | Tsx => ((if self == Ts {tree_sitter_typescript::LANGUAGE_TYPESCRIPT} else {tree_sitter_typescript::LANGUAGE_TSX}).into(), &[query!("ecma"), query!("typescript"), tree_sitter_typescript::TAGS_QUERY, tree_sitter_javascript::TAGS_QUERY]),
            Js => (tree_sitter_javascript::LANGUAGE.into(), &[query!("ecma"), query!("javascript"), tree_sitter_javascript::TAGS_QUERY]),
            Python => (tree_sitter_python::LANGUAGE.into(), &[query!("python"), tree_sitter_python::TAGS_QUERY]),
            Go => (tree_sitter_go::LANGUAGE.into(), &[query!("go"), tree_sitter_go::TAGS_QUERY]),
            C => (tree_sitter_c::LANGUAGE.into(), &[query!("c_family"), tree_sitter_c::TAGS_QUERY]),
            Cpp => (tree_sitter_cpp::LANGUAGE.into(), &[query!("c_family"), query!("cpp"), tree_sitter_cpp::TAGS_QUERY]),
            CSharp => (tree_sitter_c_sharp::LANGUAGE.into(), &[query!("c_sharp")]),
            Java => (tree_sitter_java::LANGUAGE.into(), &[query!("java"), tree_sitter_java::TAGS_QUERY]),
            Kotlin => (tree_sitter_kotlin_ng::LANGUAGE.into(), &[query!("kotlin")]),
            Gd => (tree_sitter_gdscript::LANGUAGE.into(), &[query!("gdscript")]),
            Shader => (tree_sitter_gdshader::LANGUAGE.into(), &[query!("gdshader")]),
            Luau => (tree_sitter_luau::LANGUAGE.into(), &[query!("luau")]),
            Swift => (tree_sitter_swift::LANGUAGE.into(), &[query!("swift"), tree_sitter_swift::TAGS_QUERY]),
            Css => (tree_sitter_css::LANGUAGE.into(), &[query!("css")]),
            Html => (tree_sitter_html::LANGUAGE.into(), &[query!("html")]),
            Xml => (tree_sitter_xml::LANGUAGE_XML.into(), &[query!("xml")]),
        };
        let mut config = TagsConfiguration::new(language, &parts.join("\n"), "").unwrap_or_else(|err| panic!("{self:?}: {err}"));
        for index in 0..config.query.pattern_count() {
            let is_definition = config.query.capture_names().iter().zip(config.query.capture_quantifiers(index))
                .any(|(name, count)| name.starts_with("definition.") && *count != tree_sitter::CaptureQuantifier::Zero);
            if !is_definition { config.query.disable_pattern(index); }
        }
        config
    }
}
