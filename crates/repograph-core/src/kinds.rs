use crate::api::FileKind;
pub fn extension(path: &str) -> &str {
    std::path::Path::new(path)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
}

pub(crate) fn markdown(path: &str) -> bool {
    let ext = extension(path);
    ext.eq_ignore_ascii_case("md") || ext.eq_ignore_ascii_case("markdown")
}

impl crate::config::Config {
    pub fn kind_override(&self, path: &str) -> Option<FileKind> {
        if self.kinds.is_empty() { return None; }
        let ext = extension(path);
        if ext.bytes().any(|c| c.is_ascii_uppercase()) {
            self.kinds.get(&ext.to_ascii_lowercase())
        } else {
            self.kinds.get(ext)
        }.copied()
    }
}

impl FileKind {
    pub fn of(path: &str) -> Self {
        let ext = extension(path);
        if ext.bytes().any(|c| c.is_ascii_uppercase()) {
            Self::of_ext(&ext.to_ascii_lowercase())
        } else {
            Self::of_ext(ext)
        }
    }

    pub fn of_ext(ext: &str) -> Self {
        match ext {
            "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "tga" | "svg" | "avif" => Self::Image,
            "glb" | "gltf" | "fbx" | "obj" | "blend" => Self::Model,
            "mp4" | "webm" | "mov" | "m4v" => Self::Video,
            "wav" | "mp3" | "ogg" | "flac" | "m4a" => Self::Audio,
            "md" | "markdown" => Self::Doc,
            "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" | "mts" | "rs" | "py" | "cs" | "html"
            | "css" | "scss" | "sass" | "less" | "sh" | "bash" | "zsh" | "fish" | "ps1" | "bat"
            | "c" | "h" | "cc" | "cpp" | "cxx" | "hpp" | "hh" | "hxx" | "m" | "mm" | "swift"
            | "java" | "kt" | "kts" | "scala" | "groovy" | "go" | "rb" | "php" | "lua" | "dart"
            | "zig" | "ex" | "exs" | "erl" | "hs" | "ml" | "clj" | "jl" | "r" | "pl" | "sql"
            | "vue" | "svelte" | "astro" => Self::Code,
            "json" | "jsonl" | "ndjson" | "toml" | "yaml" | "yml" | "csv" | "tsv" | "xml"
            | "ini" | "cfg" | "txt" | "po" => Self::Data,
            _ => Self::Other,
        }
    }

    pub fn media(self) -> bool {
        matches!(self, Self::Image | Self::Model | Self::Video | Self::Audio)
    }
}
