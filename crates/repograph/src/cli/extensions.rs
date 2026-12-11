use anyhow::{Context, Result, ensure};
use clap::{Args, Subcommand, ValueEnum};
use repograph_core::{config::Settings, plugins::Point, scan::{self, Repo}};
use repograph_server::runtime::{self, CancellationToken, Prepared};
use serde_json::{Value, json};
use std::{fs, io::Write, path::{Path, PathBuf}, process::ExitCode};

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
    Preview { plugin_id: String, path: String, #[arg(long, default_value_t = 1)] page: usize, #[arg(long, value_name = "FILE")] out: Option<PathBuf>, #[command(flatten)] project: Project },
    Import { plugin_id: String, source: PathBuf, dest: String, #[command(flatten)] project: Project, #[arg(long)] dry_run: bool },
    Tx { #[command(subcommand)] command: Tx },
}
#[derive(Subcommand)]
pub(super) enum Tx { Undo { batch_id: String, #[command(flatten)] project: Project } }

impl Command {
    fn project(&self) -> &Project {
        match self { Self::Extract(s) | Self::Check { selection: s, .. } => &s.project, Self::Action { project, .. } | Self::Preview { project, .. } | Self::Import { project, .. } | Self::Tx { command: Tx::Undo { project, .. } } => project }
    }
}
fn severity(value: &Value) -> Option<Severity> {
    match value.as_str()? { "info" => Some(Severity::Info), "warning" => Some(Severity::Warning), "error" => Some(Severity::Error), _ => None }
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
    ensure!(!paths.is_empty(), repograph_core::tr!("cli.message_212"));
    let mut requests = Vec::new();
    for batch in paths.chunks(128) {
        if point == Point::Check {
            for path in batch { ensure!(runtime::valid_path(path) && !settings.is_metadata(path), repograph_core::tr!("cli.message_213")); repograph_core::access::open(&root, &settings.config.scan, path)?; }
            requests.push(json!({"scope_paths":batch}));
        } else {
            let files = batch.iter().map(|path| Ok(json!({"path":path,"sha256":prepared.fingerprint(path, &settings)?}))).collect::<Result<Vec<_>>>()?;
            requests.push(json!({"files":files}));
        }
    }
    let key = if threshold.is_some() { "findings" } else { "items" };
    let method = if threshold.is_some() { "run_checks" } else { "extract_batch" };
    let output = prepared.run(method, requests, CancellationToken::new(), |result, _| runtime::entries(point, result)).await?;
    let entries: Vec<_> = output.results.into_iter().flatten().collect();
    let failed = threshold.is_some_and(|t| entries.iter().any(|v| severity(&v["severity"]).is_some_and(|s| s >= t)));
    Ok((json!({(key):entries,"ignored_optional_capabilities":output.ignored_optional_capabilities,"missing_tools":prepared.missing_exec()}), if failed { 6 } else { 0 }))
}
async fn execute(command: Command, config: Option<&Path>, catalog: Option<&Path>) -> Result<(Value, u8)> {
    let root = scan::root(&command.project().repo).context(repograph_core::tr!("cli.message_214"))?;
    let settings = Settings::open(&root, config, catalog)?;
    match command {
        Command::Extract(s) => inspect(root, settings, s, None).await,
        Command::Check { selection, severity } => inspect(root, settings, selection, Some(severity)).await,
        Command::Action { plugin_id, paths, project, dry_run, action_id } => {
            let p = Prepared::resolve(&root, &plugin_id, Point::FileAction, &runtime::capabilities())?;
            let result = p.action(&settings, &paths, action_id.as_deref(), dry_run, project.read_only, CancellationToken::new()).await?;
            Ok((serde_json::to_value(result)?, 0))
        }
        Command::Preview { plugin_id, path, page, out, .. } => {
            ensure!(page > 0, repograph_core::tr!("cli.message_215"));
            ensure!(runtime::valid_path(&path) && !settings.is_metadata(&path), repograph_core::tr!("cli.message_213"));
            repograph_core::access::open(&root, &settings.config.scan, &path).with_context(|| repograph_core::tr!("cli.message_216", path = path))?;
            let prepared = Prepared::resolve(&root, &plugin_id, Point::Previewer, &runtime::capabilities())?;
            let ext = Path::new(&path).extension().and_then(|s| s.to_str()).unwrap_or_default();
            ensure!(prepared.manifest().previewer.as_ref().is_some_and(|s| s.extensions.iter().any(|x| x.eq_ignore_ascii_case(ext))), repograph_core::tr!("cli.message_217"));
            let (shown, artifact, _stage) = repograph_server::render_page(&prepared, &path, page).await?;
            let image = match (artifact, out) {
                (Some(file), Some(out)) => { fs::copy(file, &out).context(repograph_core::tr!("cli.message_218"))?; Some(out) }
                _ => None,
            };
            let mut value = serde_json::to_value(&shown)?;
            value["image"] = json!(image);
            Ok((value, 0))
        }
        Command::Import { plugin_id, source, dest, project, dry_run } => {
            let source = source.canonicalize().ok().filter(|s| s.is_dir()).context(repograph_core::tr!("cli.message_219"))?;
            let p = Prepared::resolve(&root, &plugin_id, Point::Importer, &runtime::capabilities())?.with_source(source)?;
            let result = p.import(&settings, &dest, dry_run, project.read_only, CancellationToken::new()).await?;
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
