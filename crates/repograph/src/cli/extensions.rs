use anyhow::{Context, Result, ensure};
use clap::{Args, Subcommand, ValueEnum};
use repograph_core::{config::Settings, plugins::Point, scan::{self, Repo}};
use repograph_server::runtime::{self, CancellationToken, Prepared};
use serde_json::{Value, json};
use std::{io::Write, path::{Path, PathBuf}, process::ExitCode};

#[derive(Args)]
pub(super) struct Project {
    #[arg(long, default_value = ".")] repo: PathBuf,
    #[arg(long)] read_only: bool,
    #[arg(long)] json: bool,
}
#[derive(Args)]
pub(super) struct Selection {
    plugin_id: String,
    paths: Vec<String>,
    #[command(flatten)] project: Project,
}
#[derive(Clone, Copy, PartialEq, PartialOrd, ValueEnum)]
pub(super) enum Severity { Info, Warning, Error }
#[derive(Subcommand)]
pub(super) enum Command {
    Extract(Selection),
    Check { #[command(flatten)] selection: Selection, #[arg(long, value_enum, default_value = "error")] severity: Severity },
    Action { plugin_id: String, #[arg(required = true)] paths: Vec<String>, #[command(flatten)] project: Project, #[arg(long)] dry_run: bool, #[arg(long)] action_id: Option<String> },
    Tx { #[command(subcommand)] command: Tx },
}
#[derive(Subcommand)]
pub(super) enum Tx { Undo { batch_id: String, #[command(flatten)] project: Project } }

impl Command {
    fn project(&self) -> &Project {
        match self { Self::Extract(s) | Self::Check { selection: s, .. } => &s.project, Self::Action { project, .. } | Self::Tx { command: Tx::Undo { project, .. } } => project }
    }
}
fn severity(value: &Value) -> Option<Severity> {
    match value.as_str()? { "info" => Some(Severity::Info), "warning" => Some(Severity::Warning), "error" => Some(Severity::Error), _ => None }
}
fn fields(value: &Value, allowed: &[&str]) -> bool {
    value.as_object().is_some_and(|obj| obj.keys().all(|k| allowed.contains(&k.as_str())))
}
fn text(value: &Value) -> bool { value.as_str().is_some_and(|s| !s.is_empty()) }
fn valid_entry(point: Point, v: &Value) -> bool {
    if !v["path"].as_str().is_some_and(runtime::valid_path) { return false; }
    if point == Point::Check {
        fields(v, &["rule_id", "severity", "path", "line", "message", "quick_fix_action"])
            && severity(&v["severity"]).is_some() && text(&v["rule_id"]) && text(&v["message"])
            && v.get("line").is_none_or(|l| l.as_u64().is_some_and(|n| n > 0))
            && v.get("quick_fix_action").is_none_or(Value::is_string)
    } else {
        fields(v, &["path", "facets", "text_excerpt", "refs", "symbols"]) && v["facets"].is_object()
            && v.get("text_excerpt").is_none_or(Value::is_string)
            && v.get("symbols").is_none_or(|s| s.as_array().is_some_and(|a| a.iter().all(Value::is_string)))
            && v.get("refs").is_none_or(|r| r.as_array().is_some_and(|a| a.iter().all(|edge| fields(edge, &["target", "kind"]) && text(&edge["target"]) && text(&edge["kind"]))))
    }
}
async fn inspect(root: PathBuf, settings: Settings, selection: Selection, threshold: Option<Severity>) -> Result<(Value, u8)> {
    let point = if threshold.is_some() { Point::Check } else { Point::Extractor };
    let prepared = Prepared::resolve(&root, &selection.plugin_id, point, &runtime::capabilities())?;
    prepared.require_project_read()?;
    let exts = prepared.manifest().extractor.as_ref().map(|s| &s.extensions);
    let (paths, settings) = if selection.paths.is_empty() {
        let repo = Repo::scan(root.clone(), settings)?;
        let paths = repo.files.iter().filter(|f| !f.noise && exts.is_none_or(|xs| xs.iter().any(|x| Path::new(f.path.as_ref()).extension().and_then(|s| s.to_str()).is_some_and(|s| s.eq_ignore_ascii_case(x))))).map(|f| f.path.to_string()).collect();
        (paths, repo.settings)
    } else { (selection.paths, settings) };
    ensure!(!paths.is_empty(), "找不到適用的檔案，請提供專案相對路徑。");
    let mut requests = Vec::new();
    for batch in paths.chunks(128) {
        if point == Point::Check {
            for path in batch { ensure!(runtime::valid_path(path) && !settings.is_metadata(path), "請選取一般專案檔案。"); repograph_core::access::open(&root, &settings.config.scan, path)?; }
            requests.push(json!({"scope_paths":batch}));
        } else {
            let files = batch.iter().map(|path| Ok(json!({"path":path,"sha256":prepared.fingerprint(path, &settings)?}))).collect::<Result<Vec<_>>>()?;
            requests.push(json!({"files":files}));
        }
    }
    let key = if threshold.is_some() { "findings" } else { "items" };
    let method = if threshold.is_some() { "run_checks" } else { "extract_batch" };
    let output = prepared.run(method, requests, CancellationToken::new(), |mut result, _| {
        if !fields(&result, &[key]) { return Err(runtime::invalid_reply()); }
        let entries = result.get_mut(key).and_then(Value::as_array_mut)
            .filter(|rows| (point == Point::Check || !rows.is_empty()) && rows.iter().all(|row| valid_entry(point, row)))
            .ok_or_else(runtime::invalid_reply)?;
        Ok(std::mem::take(entries))
    }).await?;
    let entries: Vec<_> = output.results.into_iter().flatten().collect();
    let failed = threshold.is_some_and(|t| entries.iter().any(|v| severity(&v["severity"]).is_some_and(|s| s >= t)));
    Ok((json!({(key):entries,"ignored_optional_capabilities":output.ignored_optional_capabilities}), if failed { 6 } else { 0 }))
}
async fn execute(command: Command, config: Option<&Path>, catalog: Option<&Path>) -> Result<(Value, u8)> {
    let root = scan::root(&command.project().repo).context("找不到專案目錄，請檢查 --repo 路徑。")?;
    let settings = Settings::load(&root, config)?.with_catalog(&root, catalog)?;
    match command {
        Command::Extract(s) => inspect(root, settings, s, None).await,
        Command::Check { selection, severity } => inspect(root, settings, selection, Some(severity)).await,
        Command::Action { plugin_id, paths, project, dry_run, action_id } => {
            let p = Prepared::resolve(&root, &plugin_id, Point::FileAction, &runtime::capabilities())?;
            let result = p.action(&settings, &paths, action_id.as_deref(), dry_run, project.read_only, CancellationToken::new()).await?;
            Ok((serde_json::to_value(result)?, 0))
        }
        Command::Tx { command: Tx::Undo { batch_id, project } } => { runtime::undo(&root, &batch_id, project.read_only)?; Ok((json!({"batch_id":batch_id,"restored":true}), 0)) }
    }
}
pub(super) fn run(command: Command, config: Option<&Path>, catalog: Option<&Path>, out: &mut impl Write) -> Result<ExitCode> {
    let machine = command.project().json;
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build()?;
    let code = match rt.block_on(execute(command, config, catalog)) {
        Ok((value, code)) => { if machine { super::json(out, &value)?; } else { serde_json::to_writer_pretty(&mut *out, &value)?; writeln!(out)?; } code }
        Err(error) => { let code = runtime::exit_code(&error); if machine { super::json(out, &json!({"error":{"code":code,"message":error.to_string()}}))?; } else { eprintln!("{error}"); } code }
    };
    out.flush()?;
    Ok(ExitCode::from(code))
}
