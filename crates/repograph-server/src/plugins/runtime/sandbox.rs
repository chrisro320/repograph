use super::{Prepared, denied};
use crate::plugins::{Process, Result, network::Broker, process::{bind, entry, isolated, launch_error, package_base}};
use repograph_core::{plugins::PermissionKind, thumbs::cache::ensure_outside};
use std::{path::Path, time::Duration};
use tokio_util::sync::CancellationToken;

pub(super) fn start(run: &Prepared, stage: &Path, cancel: CancellationToken) -> Result<Process> {
    let point = &run.resolved;
    let p = &point.program;
    let package = p.package.as_deref().ok_or_else(|| denied("本機登記的工具請使用既有的判讀命令。"))?;
    ensure_outside(&run.root, package).map_err(|_| launch_error())?;
    ensure_outside(&run.root, stage).map_err(|_| launch_error())?;
    let program = Path::new("/plugin").join(p.path.strip_prefix(package).map_err(|_| launch_error())?);
    let mut cmd = isolated();
    package_base(&mut cmd);
    for basic in ["env", "sh"] {
        let path = Path::new("/usr/bin").join(basic);
        bind(&mut cmd, "--ro-bind", path.canonicalize().map_err(|_| launch_error())?, path);
    }
    for (name, path) in &point.exec_paths {
        bind(&mut cmd, "--ro-bind", path, Path::new("/usr/bin").join(name));
    }
    if Path::new("/usr/lib/git-core").is_dir() { cmd.args(["--tmpfs", "/usr/lib/git-core"]); }
    bind(&mut cmd, "--ro-bind", package, "/plugin");
    cmd.args(["--proc", "/proc", "--dev", "/dev", "--dir", "/repo"]);
    if run.permits(PermissionKind::Read, "project_readonly") { bind(&mut cmd, "--ro-bind", &run.root, "/repo"); }
    if run.stage_write() { bind(&mut cmd, "--bind", stage, stage); }
    if let Some(source) = &run.source { bind(&mut cmd, "--ro-bind", source, "/source"); }
    cmd.args(["--chdir", "/repo"]);
    let limit = Duration::from_millis(p.timeout_ms);
    let broker = if p.domains.is_empty() { None } else { Some(Broker::open(p.domains.clone(), limit).map_err(|_| launch_error())?) };
    entry(&mut cmd, broker.as_ref())?;
    cmd.arg(program).arg("/repo");
    Process::spawn(cmd, limit, cancel, broker, true)
}
