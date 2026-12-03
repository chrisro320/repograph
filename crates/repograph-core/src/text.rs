use crate::{api::TextFile, error::missing, kinds::extension, scan::Repo};
use anyhow::Result;
pub fn preview<'a>(repo: &Repo, path: &'a str) -> Result<TextFile<'a>> {
    let f = repo.file(path).ok_or_else(|| missing(path))?;
    let ext = extension(path).to_ascii_lowercase();
    if f.kind.media() && !matches!(ext.as_str(), "gltf" | "obj" | "svg") {
        return Err(crate::error::DomainError::Binary.into());
    }
    const LIMIT: u64 = 512 * 1024;
    let b = repo.read_limited(f, LIMIT)?;
    if b.contains(&0) || std::str::from_utf8(&b).is_err_and(|e| e.error_len().is_some()) {
        return Err(crate::error::DomainError::Binary.into());
    }
    let language = match ext.as_str() {
        "md" | "markdown" => "markdown",
        "ts" | "tsx" | "mts" => "typescript",
        "js" | "jsx" | "mjs" | "cjs" => "javascript",
        "gd" => "gdscript",
        "rs" => "rust",
        "py" => "python",
        "cs" => "csharp",
        "toml" => "toml",
        "html" => "html",
        "svg" | "xml" => "xml",
        "css" | "scss" => "css",
        "yaml" | "yml" => "yaml",
        "json" | "gltf" => "json",
        "sh" => "shell",
        "tscn" | "tres" | "cfg" => "ini",
        _ => "plaintext",
    };
    Ok(TextFile {
        path,
        content: String::from_utf8_lossy(&b).into_owned(),
        truncated: f.size > LIMIT,
        language,
        size: f.size,
    })
}
