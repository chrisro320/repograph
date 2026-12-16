use crate::{error::missing, panels::{label, scalar}, plugins::runtime::{self, CancellationToken, Prepared, valid_path}, state::App};
use anyhow::Result;
use repograph_core::{error::invalid, kinds::extension, plugins::{Point, RenderMode}};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{fs, path::{Path, PathBuf}};
use tempfile::TempDir;

const FRAME_WIDTH: u32 = 1024;
const FRAME_BYTES: u64 = 16 << 20;
const MODES: [RenderMode; 3] = [RenderMode::PagedFrames, RenderMode::RasterFrame, RenderMode::TableGrid];

#[derive(Serialize)]
pub(crate) struct PreviewPlugin { id: String, revision: String, extensions: Vec<String>, modes: Vec<RenderMode> }

pub(crate) fn available(app: &App) -> Result<Vec<PreviewPlugin>> {
    Ok(app.0.plugins.registry.sections(Point::Previewer, |m| m.previewer.as_ref())?.into_iter()
        .filter(|(_, _, s)| s.render_modes.iter().any(|m| MODES.contains(m)))
        .map(|(id, revision, s)| PreviewPlugin { id, revision, extensions: s.extensions, modes: s.render_modes }).collect())
}

#[derive(Deserialize, Serialize)]
pub struct PreviewPage {
    plugin: String,
    mode: String,
    page: usize,
    page_count: Option<u32>,
    width: Option<u32>,
    height: Option<u32>,
    pub(crate) frame: Option<String>,
    columns: Option<Vec<String>>,
    rows: Option<Vec<Vec<Value>>>,
}

struct Reply { page: PreviewPage, artifact: Option<PathBuf> }

fn optional<'a>(result: &'a serde_json::Map<String, Value>, key: &str) -> Option<&'a Value> {
    result.get(key).filter(|v| !v.is_null())
}

fn reply(value: Value, stage: &Path, path: &str, page: usize, plugin: &str) -> Result<Reply> {
    let bad = runtime::invalid_reply;
    let Value::Object(result) = value else { return Err(bad()) };
    let known = ["path", "mode", "artifact_file", "mime", "width", "height", "page_count", "columns", "rows", "peaks"];
    if !result.keys().all(|k| known.contains(&k.as_str())) || result.get("path").and_then(Value::as_str) != Some(path) { return Err(bad()); }
    let mode = result.get("mode").and_then(Value::as_str).filter(|m| matches!(*m, "raster_frame" | "paged_frames" | "table_grid")).ok_or_else(bad)?.to_owned();
    let positive = |key: &str| -> Result<Option<u32>> {
        optional(&result, key).map(|v| v.as_u64().and_then(|n| u32::try_from(n).ok()).filter(|n| *n > 0).ok_or_else(bad)).transpose()
    };
    let (width, height, page_count) = (positive("width")?, positive("height")?, positive("page_count")?);
    let artifact = match optional(&result, "artifact_file") {
        None => None,
        Some(Value::String(name)) if valid_path(name) => {
            let file = stage.join(name);
            let meta = fs::symlink_metadata(&file).map_err(|_| bad())?;
            let image = matches!(result.get("mime").and_then(Value::as_str), Some("image/png" | "image/jpeg" | "image/webp"));
            if !meta.is_file() || meta.len() > FRAME_BYTES || !image || width.is_none() || height.is_none() { return Err(bad()); }
            Some(file)
        }
        Some(_) => return Err(bad()),
    };
    let columns = match optional(&result, "columns") {
        None => None,
        Some(Value::Array(c)) if c.iter().all(label) => Some(c.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect()),
        Some(_) => return Err(bad()),
    };
    let rows = match optional(&result, "rows") {
        None => None,
        Some(Value::Array(r)) if r.iter().all(|row| row.as_array().is_some_and(|cells| cells.iter().all(scalar))) =>
            Some(r.iter().filter_map(|row| row.as_array().cloned()).collect()),
        Some(_) => return Err(bad()),
    };
    if (mode == "table_grid") == artifact.is_some() || (mode == "table_grid" && (columns.is_none() || rows.is_none())) { return Err(bad()); }
    Ok(Reply { page: PreviewPage { plugin: plugin.into(), mode, page, page_count, width, height, frame: None, columns, rows }, artifact })
}

pub async fn render_page(prepared: &Prepared, path: &str, page: usize) -> Result<(PreviewPage, Option<PathBuf>, TempDir)> {
    prepared.require_project_read()?;
    let section = prepared.manifest().previewer.as_ref().ok_or_else(|| invalid(repograph_core::tr!("server.message_001")))?;
    let mode = MODES.into_iter().find(|m| section.render_modes.contains(m)).ok_or_else(|| invalid(repograph_core::tr!("server.message_002")))?;
    let plugin = prepared.manifest().id.clone();
    let cancel = CancellationToken::new();
    let _guard = cancel.clone().drop_guard();
    let request = json!({"path": path, "mode": mode, "page": page, "width": FRAME_WIDTH});
    let output = prepared.run("render_preview", vec![request], cancel, |v, stage| reply(v, stage, path, page, &plugin)).await?;
    let Reply { page, artifact } = output.results.into_iter().next().expect("one shot");
    Ok((page, artifact, output.stage))
}

pub(crate) async fn render(app: &App, path: String, page: usize) -> Result<(PreviewPage, Option<PathBuf>)> {
    let locale = repograph_core::i18n::current();
    let generation = app.index().await?;
    let (plugin, sha, base, metadata, cached) = {
        let (app, path) = (app.clone(), path.clone());
        tokio::task::spawn_blocking(move || -> Result<_> {
            let file = generation.repo.file(&path).filter(|f| !f.is_linked()).ok_or_else(|| missing(repograph_core::tr!("server.message_000")))?;
            let ext = extension(&path);
            let plugin = available(&app)?.into_iter().find(|p| p.extensions.iter().any(|e| e.eq_ignore_ascii_case(ext)))
                .ok_or_else(|| missing(repograph_core::tr!("server.message_003")))?;
            let sha = generation.repo.hash(file).ok_or_else(|| missing(repograph_core::tr!("server.message_004")))?.to_string();
            let base = app.0.cache_dir.join("derived").join(&plugin.id).join(&plugin.revision).join(format!("preview-{sha}-{page}-{FRAME_WIDTH}"));
            let metadata = base.with_extension(format!("{}.json", locale.tag()));
            let cached = fs::read(&metadata).ok().and_then(|bytes| serde_json::from_slice::<PreviewPage>(&bytes).ok())
                .filter(|p| p.frame.is_none() || base.with_extension("img").is_file());
            Ok((plugin, sha, base, metadata, cached))
        }).await??
    };
    let frame = base.with_extension("img");
    if let Some(cached) = cached {
        let image = cached.frame.is_some().then_some(frame);
        return Ok((cached, image));
    }
    let root = app.0.plugins.root.clone();
    let id = plugin.id.clone();
    let prepared = tokio::task::spawn_blocking(move || Prepared::resolve(&root, &id, Point::Previewer, &runtime::capabilities()).map(|p| p.with_locale(locale))).await??;
    let (mut shown, artifact, stage) = render_page(&prepared, &path, page).await?;
    if artifact.is_some() { shown.frame = Some(format!("{}-{sha}-{}", plugin.revision, shown.page)); }
    tokio::task::spawn_blocking(move || -> Result<(PreviewPage, Option<PathBuf>)> {
        let dir = base.parent().expect("cache dir");
        fs::create_dir_all(dir)?;
        if let Some(artifact) = &artifact {
            let tmp = tempfile::NamedTempFile::new_in(dir)?;
            fs::copy(artifact, tmp.path())?;
            tmp.persist(&frame)?;
        }
        let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
        serde_json::to_writer(&mut tmp, &shown)?;
        tmp.persist(&metadata)?;
        drop(stage);
        Ok((shown, artifact.map(|_| frame)))
    }).await?
}
