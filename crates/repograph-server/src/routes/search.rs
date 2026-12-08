use super::{query::Params, run};
use crate::{error::{bad, missing, ok}, state::App};
use axum::{extract::{Query, State}, response::Response};
use repograph_core::search::{self, FileHit, SymbolHit, TextHit};
use serde::Serialize;
use std::time::{Duration, Instant};

#[derive(Default, Serialize)]
struct Results<'a> {
    files: Vec<FileHit<'a>>,
    symbols: Vec<SymbolHit<'a>>,
    text: Vec<TextHit<'a>>,
    partial: bool,
}

pub(crate) async fn get(State(app): State<App>, Query(q): Query<Params>) -> Response {
    run(app, move |_, i| {
        let query = q.required("q")?.trim();
        if query.chars().count() > 128 { return Err(bad("搜尋字串最多 128 字元。")); }
        let limit = q.number("limit", 10)?.min(search::MAX_HITS);
        let noise = q.flag("include_noise", false)?;
        let kind = q.get("kind");
        if !matches!(kind, None | Some("files" | "symbols" | "text")) { return Err(bad("未知的搜尋類型。")); }
        let mut result = Results::default();
        if !query.is_empty() && limit > 0 {
            if kind.is_none_or(|k| k == "files") { result.files = i.paths.search(&i.repo, query, limit); }
            if kind.is_none_or(|k| k == "symbols") { result.symbols = i.symbols.search(query, limit); }
            if kind.is_none_or(|k| k == "text") {
                (result.text, result.partial) = search::content(&i.repo, &i.contributions, query, noise, limit, Instant::now() + Duration::from_millis(200));
            }
        }
        Ok(ok(&result))
    }).await
}

pub(crate) async fn excerpt(State(app): State<App>, Query(q): Query<Params>) -> Response {
    run(app, move |_, i| {
        let path = q.path(&i.repo)?;
        let plugin = q.required("plugin")?;
        let text = i.contributions.get(plugin).and_then(|c| c.files.get(path.as_ref())).and_then(|item| item.text_excerpt.as_deref())
            .filter(|_| i.repo.file(&path).is_some_and(|f| !f.private_key && i.repo.unchanged(f)))
            .ok_or_else(|| missing("找不到這份擷取文字。"))?;
        Ok(ok(&serde_json::json!({"path":path, "content":text, "truncated":false, "language":"plaintext", "size":text.len()})))
    }).await
}
