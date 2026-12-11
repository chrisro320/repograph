use super::Prepared;
use crate::plugins::{Process, Result, process::launch_error};
use repograph_core::{plugins::{PermissionKind, PointProgram}, thumbs::cache::ensure_outside};
use std::{path::{Path, PathBuf}, time::Duration};
use tokio_util::sync::CancellationToken;
#[cfg(target_os = "linux")]
use {super::denied, crate::plugins::{network::Broker, process::{bind, isolated, package_base, runner}}, tokio::process::Command};

#[cfg(target_os = "linux")]
fn packaged(cmd: &mut Command, point: &PointProgram, root: &Path, read_project: bool) -> Result<PathBuf> {
    let p = &point.program;
    let package = p.package.as_deref().ok_or_else(|| denied(repograph_core::tr!("server.message_164")))?;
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

#[cfg(target_os = "linux")]
fn broker(point: &PointProgram, limit: Duration) -> Result<Option<Broker>> {
    Broker::for_program(&point.program, limit).map_err(|_| launch_error())
}

#[cfg(target_os = "linux")]
pub(super) fn start(run: &Prepared, stage: &Path, cancel: CancellationToken) -> Result<Process> {
    ensure_outside(&run.root, stage).map_err(|_| launch_error())?;
    let mut cmd = isolated();
    let program = packaged(&mut cmd, &run.resolved, &run.root, run.permits(PermissionKind::Read, "project_readonly"))?;
    if run.stage_write() { bind(&mut cmd, "--bind", stage, stage); }
    if let Some(source) = &run.source { bind(&mut cmd, "--ro-bind", source, "/source"); }
    cmd.args(["--chdir", "/repo"]);
    let limit = Duration::from_millis(run.resolved.program.timeout_ms);
    let broker = broker(&run.resolved, limit)?;
    runner(&mut cmd, &run.resolved.program, program, &run.root, broker.as_ref(), Some(run.locale.tag()))?;
    cmd.arg("/repo");
    Process::spawn(cmd, limit, cancel, broker, true)
}

#[cfg(target_os = "linux")]
pub(super) fn session(root: &Path, point: &PointProgram, stage: &Path, work: &Path, cancel: CancellationToken, locale: repograph_core::i18n::Locale) -> Result<(Process, PathBuf)> {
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
    runner(&mut cmd, p, program, root, broker.as_ref(), Some(locale.tag()))?;
    cmd.arg(&project);
    Ok((Process::spawn(cmd, limit, cancel, broker, true)?, project))
}

#[cfg(not(target_os = "linux"))]
pub(super) fn start(run: &Prepared, stage: &Path, cancel: CancellationToken) -> Result<Process> {
    let p = &run.resolved.program;
    crate::plugins::process::require_bundle(p)?;
    if !run.permits(PermissionKind::Read, "project_readonly") { return Err(super::denied(repograph_core::tr!("server.message_165"))); }
    Process::direct(p, vec![run.root.as_os_str().to_owned()], &run.root, Some(stage),
        Duration::from_millis(p.timeout_ms), cancel, true, run.locale)
}

#[cfg(not(target_os = "linux"))]
pub(super) fn session(root: &Path, point: &PointProgram, stage: &Path, work: &Path, cancel: CancellationToken, locale: repograph_core::i18n::Locale) -> Result<(Process, PathBuf)> {
    let p = &point.program;
    crate::plugins::process::require_bundle(p)?;
    for dir in [stage, work] { ensure_outside(root, dir).map_err(|_| launch_error())?; }
    let process = Process::direct(p, vec![root.as_os_str().to_owned()], root, Some(&work.join("tmp")),
        Duration::from_millis(p.timeout_ms), cancel, true, locale)?;
    Ok((process, root.to_owned()))
}
