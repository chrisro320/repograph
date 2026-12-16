use super::{query::Params, run};
use crate::{error::{bad, classify, ok}, security::csp::protect, state::App};
use anyhow::Result;
use axum::{
    body::Body,
    extract::{Query, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use repograph_core::{scan::Repo, structure, text};
use std::{
    fs::File,
    io::{Seek, SeekFrom},
};
use tokio::io::AsyncReadExt;
use tokio_util::io::ReaderStream;
pub(crate) async fn panels(State(app): State<App>, Query(q): Query<Params>) -> Response {
    let result = async {
        let path = q.required("path")?.to_owned();
        let mount = serde_json::from_value(serde_json::json!(q.required("mount")?)).map_err(|_| bad(repograph_core::tr!("server.unknown_mount")))?;
        crate::panels::inspect(app, path, mount).await
    }.await;
    match result {
        Ok(cards) => ok(&serde_json::json!({"panels": cards})),
        Err(e) => classify(e).into_response(),
    }
}
async fn preview_page(app: &App, q: &Params) -> anyhow::Result<(crate::previews::PreviewPage, Option<std::path::PathBuf>)> {
    let page = q.number("page", 1)?;
    if page == 0 { return Err(bad(repograph_core::tr!("server.invalid_page"))); }
    crate::previews::render(app, q.required("path")?.to_owned(), page).await
}
pub(crate) async fn preview(State(app): State<App>, Query(q): Query<Params>) -> Response {
    match preview_page(&app, &q).await {
        Ok((page, _)) => ok(&page),
        Err(e) => classify(e).into_response(),
    }
}
pub(crate) async fn preview_frame(State(app): State<App>, Query(q): Query<Params>, h: HeaderMap) -> Response {
    let result = async {
        let (page, frame) = preview_page(&app, &q).await?;
        let frame = frame.ok_or_else(|| crate::error::missing(repograph_core::tr!("server.message_093")))?;
        tokio::task::spawn_blocking(move || {
            raw(File::open(&frame)?, frame.to_str().unwrap_or_default(), page.frame, &h, true)
        }).await?
    }.await;
    result.unwrap_or_else(|e| classify(e).into_response())
}
fn range(v: &str, size: u64) -> Option<(u64, u64)> {
    let (l, r) = v.strip_prefix("bytes=")?.split_once('-')?;
    if size == 0 {
        return None;
    }
    if l.is_empty() {
        let suffix: u64 = r.parse().ok()?;
        return (suffix != 0).then_some((size.saturating_sub(suffix), size - 1));
    }
    let start: u64 = l.parse().ok()?;
    let end = if r.is_empty() {
        size - 1
    } else {
        r.parse::<u64>().ok()?.min(size - 1)
    };
    (start <= end).then_some((start, end))
}
pub(super) fn raw(
    mut f: File,
    path: &str,
    tag: Option<String>,
    req: &HeaderMap,
    immutable: bool,
) -> Result<Response> {
    let m = f.metadata()?;
    let size = m.len();
    let mime = repograph_core::media::Format::probe(&f)?.map_or_else(
        || {
            mime_guess::from_path(path)
                .first_raw()
                .unwrap_or("application/octet-stream")
        },
        |f| f.mime(),
    );
    let tag = match tag {
        Some(tag) => tag,
        None => repograph_core::platform::file_tag(&f)?,
    };
    let etag = format!("\"{tag}\"");
    let mut r = Response::builder()
        .header(header::ETAG, &etag)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(
            header::CACHE_CONTROL,
            if immutable {
                "private, max-age=31536000, immutable"
            } else {
                "private, no-cache"
            },
        )
        .header(header::CONTENT_TYPE, mime);
    protect(r.headers_mut().expect("valid headers"));
    if req
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|s| {
            s.split(',')
                .map(str::trim)
                .any(|t| t == "*" || t.trim_start_matches("W/") == etag)
        })
    {
        return Ok(r.status(StatusCode::NOT_MODIFIED).body(Body::empty())?);
    }
    let mut length = size;
    if let Some(v) = req.get(header::RANGE).filter(|_| {
        req.get(header::IF_RANGE)
            .is_none_or(|v| v.as_bytes() == etag.as_bytes())
    }) {
        let Some((a, b)) = v.to_str().ok().and_then(|v| range(v, size)) else {
            return Ok(r
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{size}"))
                .body(Body::empty())?);
        };
        f.seek(SeekFrom::Start(a))?;
        length = b - a + 1;
        r = r
            .status(StatusCode::PARTIAL_CONTENT)
            .header(header::CONTENT_RANGE, format!("bytes {a}-{b}/{size}"));
    }
    let file = tokio::fs::File::from_std(f).take(length);
    Ok(r.header(header::CONTENT_LENGTH, length)
        .body(Body::from_stream(ReaderStream::new(file)))?)
}
pub(super) fn worktree(repo: &Repo, p: &str, h: &HeaderMap, immutable: bool) -> Result<Response> {
    raw(repo.open(p)?, p, None, h, immutable)
}
pub(crate) async fn file(
    State(app): State<App>,
    Query(q): Query<Params>,
    h: HeaderMap,
) -> Response {
    run(app, move |_, i| {
        let p = q.required("path")?;
        if i.repo.file(p).is_some_and(|f| f.is_linked()) {
            return raw(i.repo.open_media(p)?, p, None, &h, false);
        }
        worktree(&i.repo, &q.path(&i.repo)?, &h, false)
    })
    .await
}
pub(crate) async fn text(State(app): State<App>, Query(q): Query<Params>) -> Response {
    run(app, move |_, i| {
        Ok(ok(&text::preview(&i.repo, &q.path(&i.repo)?)?))
    })
    .await
}
pub(crate) async fn structure(State(app): State<App>, Query(q): Query<Params>) -> Response {
    run(app, move |_, i| {
        Ok(ok(&structure::preview(&i.repo, &q.path(&i.repo)?)?))
    })
    .await
}
