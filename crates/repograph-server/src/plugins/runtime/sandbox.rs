use super::{Prepared, denied};
use crate::plugins::{Process, Result, network::Broker, process::{bind, entry, isolated, launch_error, package_base}};
use repograph_core::{plugins::{PermissionKind, PointProgram}, thumbs::cache::ensure_outside};
use std::{path::{Path, PathBuf}, time::Duration};
use tokio::process::Command;
use tokio_util::sync::CancellationToken;

fn packaged(cmd: &mut Command, point: &PointProgram, root: &Path, read_project: bool) -> Result<PathBuf> {
    let p = &point.program;
    let package = p.package.as_deref().ok_or_else(|| denied("本機登記的工具請使用既有的判讀命令。"))?;
    ensure_outside(root, package).map_err(|_| launch_error())?;
    let program = Path::new("/plugin").join(p.path.strip_prefix(package).map_err(|_| launch_error())?);
    package_base(cmd);
    for basic in ["env", "sh"] {
        let path = Path::new("/usr/bin").join(basic);
        bind(cmd, "--ro-bind", path.canonicalize().map_err(|_| launch_error())?, path);
    }
    for (name, path) in &point.exec_paths {
        bind(cmd, "--ro-bind", path, Path::new("/usr/bin").join(name));
    }
    if Path::new("/usr/lib/git-core").is_dir() { cmd.args(["--tmpfs", "/usr/lib/git-core"]); }
    bind(cmd, "--ro-bind", package, "/plugin");
    cmd.args(["--proc", "/proc", "--dev", "/dev", "--dir", "/repo"]);
    if read_project { bind(cmd, "--ro-bind", root, "/repo"); }
    Ok(program)
}

fn broker(point: &PointProgram, limit: Duration) -> Result<Option<Broker>> {
    let domains = &point.program.domains;
    if domains.is_empty() { Ok(None) } else { Ok(Some(Broker::open(domains.clone(), limit).map_err(|_| launch_error())?)) }
}

pub(super) fn start(run: &Prepared, stage: &Path, cancel: CancellationToken) -> Result<Process> {
    ensure_outside(&run.root, stage).map_err(|_| launch_error())?;
    let mut cmd = isolated();
    let program = packaged(&mut cmd, &run.resolved, &run.root, run.permits(PermissionKind::Read, "project_readonly"))?;
    if run.stage_write() { bind(&mut cmd, "--bind", stage, stage); }
    if let Some(source) = &run.source { bind(&mut cmd, "--ro-bind", source, "/source"); }
    cmd.args(["--chdir", "/repo"]);
    let limit = Duration::from_millis(run.resolved.program.timeout_ms);
    let broker = broker(&run.resolved, limit)?;
    entry(&mut cmd, broker.as_ref())?;
    cmd.arg(program).arg("/repo");
    Process::spawn(cmd, limit, cancel, broker, true)
}

pub(super) fn session(root: &Path, point: &PointProgram, stage: &Path, work: &Path, cancel: CancellationToken) -> Result<(Process, PathBuf)> {
    for dir in [stage, work] { ensure_outside(root, dir).map_err(|_| launch_error())?; }
    let p = &point.program;
    let mut cmd = isolated();
    let (program, project) = if p.package.is_some() {
        (packaged(&mut cmd, point, root, true)?, PathBuf::from("/repo"))
    } else {
        cmd.arg("--share-net");
        bind(&mut cmd, "--ro-bind", "/", "/");
        if Path::new("/usr/bin/git").exists() { bind(&mut cmd, "--ro-bind", "/dev/null", "/usr/bin/git"); }
        if Path::new("/usr/lib/git-core").is_dir() { cmd.args(["--tmpfs", "/usr/lib/git-core"]); }
        cmd.args(["--proc", "/proc", "--dev", "/dev"]);
        for dir in p.writable_dirs.iter() {
            ensure_outside(root, dir).map_err(|_| launch_error())?;
            bind(&mut cmd, "--bind", dir, dir);
        }
        (p.path.clone(), root.to_owned())
    };
    bind(&mut cmd, "--bind", stage, stage);
    bind(&mut cmd, "--bind", work, work);
    cmd.arg("--setenv").arg("TMPDIR").arg(work.join("tmp"));
    cmd.arg("--chdir").arg(&project);
    let limit = Duration::from_millis(p.timeout_ms);
    let broker = if p.package.is_some() { broker(point, limit)? } else { None };
    entry(&mut cmd, broker.as_ref())?;
    cmd.arg(program).arg(&project);
    Ok((Process::spawn(cmd, limit, cancel, broker, true)?, project))
}
