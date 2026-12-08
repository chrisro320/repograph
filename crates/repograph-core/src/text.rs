use crate::{api::TextFile, error::missing, kinds::extension, scan::{FileEntry, Repo}};
use anyhow::Result;
pub(crate) const LIMIT: u64 = 512 * 1024;

pub(crate) fn read(repo: &Repo, f: &FileEntry) -> Result<String> {
    let ext = extension(&f.path).to_ascii_lowercase();
    if f.kind.media() && !matches!(ext.as_str(), "gltf" | "obj" | "svg" | "toml" | "json" | "yaml" | "yml") {
        return Err(crate::error::DomainError::Binary.into());
    }
    let b = repo.read_limited(f, LIMIT)?;
    if b.contains(&0) { return Err(crate::error::DomainError::Binary.into()); }
    match String::from_utf8(b) {
        Ok(s) => Ok(s),
        Err(e) if e.utf8_error().error_len().is_none() => Ok(String::from_utf8_lossy(e.as_bytes()).into_owned()),
        Err(_) => Err(crate::error::DomainError::Binary.into()),
    }
}

pub fn preview<'a>(repo: &Repo, path: &'a str) -> Result<TextFile<'a>> {
    let f = repo.file(path).ok_or_else(|| missing(path))?;
    let content = read(repo, f)?;
    let ext = extension(path).to_ascii_lowercase();
    let language = match ext.as_str() {
        "md" | "markdown" => "markdown",
        "ts" | "tsx" | "mts" => "typescript",
        "js" | "jsx" | "mjs" | "cjs" => "javascript",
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
        "cfg" => "ini",
        _ => "plaintext",
    };
    Ok(TextFile {
        path,
        content,
        truncated: f.size > LIMIT,
        language,
        size: f.size,
    })
}
