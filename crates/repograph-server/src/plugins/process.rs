use super::{Result, malformed, stopped, timed_out, tool_failure};
use super::network::Broker;
use crate::error::Fault;
use axum::http::StatusCode;
use repograph_core::plugins::Program;
use serde::{Serialize, de::DeserializeOwned};
use std::{ffi::OsStr, os::unix::fs::DirBuilderExt, path::{Path, PathBuf}, process::Stdio, time::Duration};
use tokio::{io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader}, process::{Child, ChildStdin, ChildStdout, Command}, time::timeout};
use tokio_util::sync::CancellationToken;

const LIMIT: u64 = 1024 * 1024;
pub(super) fn launch_error() -> Fault { Fault(StatusCode::BAD_GATEWAY, "internal", "無法啟動外掛。請安裝可用的 bubblewrap 並允許使用者命名空間；執行檔請改用系統套件安裝的版本，或在外掛設定將 exec 指到單檔版本。".into()) }

pub(crate) enum Action<'a> { Describe, Models, Get, Set, Test(&'a Path), Rehome(&'a Path), Estimate, Classify { image: &'a Path }, DraftTaxonomy { images: &'a Path }, Rerank }
impl Action<'_> {
    pub const RERANK_TIMEOUT: Duration = Duration::from_secs(20);

    pub fn label(&self) -> &'static str {
        match self { Self::Describe => "讀取外掛資料", Self::Models => "取得模型清單", Self::Get => "讀取模型順序", Self::Set => "儲存模型順序", Self::Test(_) => "測試連線", Self::Rehome(_) => "重新歸位", Self::Estimate => "估算費用", Self::Classify { .. } => "判讀類別", Self::DraftTaxonomy { .. } => "產生分類草稿", Self::Rerank => "依問題排序" }
    }
}
fn executable(name: &str, root: &Path) -> Option<PathBuf> {
    let system = Path::new("/usr/bin").join(name);
    if name != "node" { return system.canonicalize().ok().filter(|p| !p.starts_with(root)); }
    std::env::split_paths(&std::env::var_os("PATH")?).filter(|dir| dir.is_absolute()).map(|dir| dir.join(name)).filter_map(|p| p.canonicalize().ok()).find(|p| p.is_file() && !p.starts_with(root))
}
pub(super) fn bind(cmd: &mut Command, mode: &str, from: impl AsRef<OsStr>, to: impl AsRef<OsStr>) { cmd.arg(mode).arg(from).arg(to); }
pub(super) fn isolated() -> Command {
    let mut cmd = Command::new("/usr/bin/bwrap");
    cmd.args(["--die-with-parent", "--new-session", "--unshare-all", "--cap-drop", "ALL"]);
    cmd
}
pub(super) fn package_base(cmd: &mut Command) {
    cmd.args(["--clearenv", "--setenv", "HOME", "/home/plugin", "--setenv", "PATH", "/usr/bin", "--setenv", "LANG", "C.UTF-8", "--dir", "/home/plugin", "--dir", "/usr/bin", "--symlink", "usr/bin", "/bin"]);
    for dir in ["/usr/lib", "/usr/lib64", "/usr/share", "/etc/ssl", "/etc/hosts", "/etc/resolv.conf", "/etc/nsswitch.conf", "/etc/ld.so.cache", "/etc/localtime"] { bind(cmd, "--ro-bind-try", dir, dir); }
    cmd.args(["--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64"]);
}
pub(super) fn entry(cmd: &mut Command, broker: Option<&Broker>) -> Result<()> {
    if let Some(broker) = broker {
        bind(cmd, "--ro-bind", broker.socket(), "/run/repograph-connect");
        bind(cmd, "--ro-bind", std::env::current_exe().map_err(|_| launch_error())?, "/run/repograph-plugin-host");
        cmd.args(["--", "/run/repograph-plugin-host"]);
    } else { cmd.arg("--"); }
    Ok(())
}
fn sandbox(p: &Program, action: &Action<'_>, root: &Path, broker: Option<&Broker>) -> Result<Command> {
    let mut cmd = isolated();
    if p.package.is_none() { cmd.arg("--share-net"); }
    let writable = matches!(action, Action::Set);
    let program = if let Some(package) = &p.package {
        repograph_core::thumbs::cache::ensure_outside(root, package).map_err(|_| launch_error())?;
        repograph_core::thumbs::cache::ensure_outside(root, &p.settings).map_err(|_| launch_error())?;
        package_base(&mut cmd);
        for name in ["env", "sh", "bash", "node", "python3", "cat", "sleep", "tee"] {
            if let Some(path) = executable(name, root) { bind(&mut cmd, "--ro-bind", path, format!("/usr/bin/{name}")); }
        }
        if writable {
            std::fs::DirBuilder::new().recursive(true).mode(0o700).create(&p.settings).map_err(|_| launch_error())?;
        }
        if p.settings.is_dir() { bind(&mut cmd, if writable { "--bind" } else { "--ro-bind" }, &p.settings, "/home/plugin"); }
        bind(&mut cmd, "--ro-bind", package, "/plugin");
        Path::new("/plugin").join(p.path.strip_prefix(package).map_err(|_| launch_error())?)
    } else {
        bind(&mut cmd, "--ro-bind", "/", "/");
        if writable {
            repograph_core::thumbs::cache::ensure_outside(root, &p.settings).map_err(|_| launch_error())?;
            bind(&mut cmd, "--bind", &p.settings, &p.settings);
            let registration = p.settings.join("tools.toml");
            bind(&mut cmd, "--ro-bind", &registration, &registration);
            if root.starts_with(&p.settings) { bind(&mut cmd, "--ro-bind", root, root); }
        }
        if Path::new("/usr/bin/git").exists() { bind(&mut cmd, "--ro-bind", "/dev/null", "/usr/bin/git"); }
        p.path.clone()
    };
    if Path::new("/usr/lib/git-core").is_dir() { cmd.args(["--tmpfs", "/usr/lib/git-core"]); }
    cmd.args(["--proc", "/proc", "--dev", "/dev", "--chdir", "/"]);
    let input = match action { Action::Test(path) => Some((*path, "/input.png")), Action::Rehome(path) | Action::Classify { image: path } | Action::DraftTaxonomy { images: path } => Some((*path, "/input")), _ => None };
    if p.package.is_some() && let Some((from, to)) = input { bind(&mut cmd, "--ro-bind", from, to); }
    entry(&mut cmd, broker)?;
    cmd.arg(program);
    match action {
        Action::Estimate => cmd.arg("estimate"),
        Action::Classify { image } => cmd.args(["classify", "--image"]).arg(if p.package.is_some() { PathBuf::from("/input/thumbnail") } else { image.join("thumbnail") }),
        Action::DraftTaxonomy { images } => cmd.args(["draft_taxonomy", "--images"]).arg(if p.package.is_some() { Path::new("/input") } else { images }),
        Action::Describe => cmd.arg("describe"),
        Action::Models => cmd.arg("models"),
        Action::Get => cmd.args(["config", "get"]),
        Action::Set => cmd.args(["config", "set"]),
        Action::Test(file) => cmd.args(["test", "--image"]).arg(if p.package.is_some() { Path::new("/input.png") } else { file }),
        Action::Rehome(dir) => cmd.args(["rehome", "--image"]).arg(if p.package.is_some() { PathBuf::from("/input/thumbnail") } else { dir.join("thumbnail") }),
        Action::Rerank => cmd.arg("rerank"),
    };
    Ok(cmd)
}

pub(crate) struct Reaper { pub(crate) child: Child, _broker: Option<Broker>, group: bool }
impl Drop for Reaper {
    fn drop(&mut self) {
        if self.group && let Some(pid) = self.child.id().and_then(|id| rustix::process::Pid::from_raw(id as i32)) {
            let _ = rustix::process::kill_process_group(pid, rustix::process::Signal::KILL);
        }
    }
}
pub struct Process { reaper: Reaper, stdin: Option<ChildStdin>, stdout: BufReader<ChildStdout>, limit: Duration, cancel: CancellationToken }
impl Process {
    pub fn start(program: &Program, action: &Action<'_>, root: &Path, cancel: CancellationToken) -> Result<Self> {
        if cancel.is_cancelled() { return Err(stopped()); }
        let limit = if matches!(action, Action::Rerank) { Action::RERANK_TIMEOUT } else { Duration::from_millis(program.timeout_ms) };
        let broker = if !program.domains.is_empty() && !matches!(action, Action::Describe | Action::Get) { Some(Broker::open(program.domains.clone(), limit).map_err(|_| launch_error())?) } else { None };
        Self::spawn(sandbox(program, action, root, broker.as_ref())?, limit, cancel, broker, false)
    }
    pub(super) fn spawn(mut command: Command, limit: Duration, cancel: CancellationToken, broker: Option<Broker>, group: bool) -> Result<Self> {
        if group { command.process_group(0); }
        let mut child = command.current_dir("/").stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true).spawn().map_err(|_| launch_error())?;
        Ok(Self { stdin: child.stdin.take(), stdout: BufReader::new(child.stdout.take().expect("plugin stdout")), reaper: Reaper { child, _broker: broker, group }, limit, cancel })
    }
    pub(crate) fn into_parts(self) -> (ChildStdin, BufReader<ChildStdout>, Reaper) {
        (self.stdin.expect("plugin stdin"), self.stdout, self.reaper)
    }
    pub async fn once<T: DeserializeOwned>(mut self, input: &[u8]) -> Result<T> {
        let mut out = Vec::new();
        let mut stdin = self.stdin.take().expect("plugin stdin");
        let run = async {
            tokio::try_join!(async move { stdin.write_all(input).await.map_err(|_| malformed()) }, async {
                let count = (&mut self.stdout).take(LIMIT + 1).read_to_end(&mut out).await.map_err(|_| malformed())?;
                if count as u64 > LIMIT { return Err(malformed()); } Ok(())
            })?;
            if !self.reaper.child.wait().await.map_err(|_| malformed())?.success() { return Err(tool_failure(&out)); }
            serde_json::from_slice(&out).map_err(|_| malformed())
        };
        tokio::select! { biased; _ = self.cancel.cancelled() => Err(stopped()), r = timeout(self.limit, run) => r.map_err(|_| timed_out())? }
    }
    pub async fn exchange<T: DeserializeOwned>(&mut self, item: &impl Serialize) -> Result<T> {
        self.line(item, LIMIT, false, |_| true).await
    }
    pub(super) async fn line<T: DeserializeOwned>(&mut self, item: &impl Serialize, limit: u64, handshake: bool, accept: impl Fn(&T) -> bool) -> Result<T> {
        let mut bytes = serde_json::to_vec(item).map_err(|_| malformed())?;
        bytes.push(b'\n');
        if self.reaper.group && bytes.len() as u64 > limit { return Err(Fault(StatusCode::BAD_REQUEST, "bad_request", "請縮小每批送給外掛的資料量。".into())); }
        let run = async {
            self.stdin.as_mut().expect("plugin stdin").write_all(&bytes).await.map_err(|_| if handshake { launch_error() } else { malformed() })?;
            loop {
                bytes.clear();
                let n = (&mut self.stdout).take(limit + 1).read_until(b'\n', &mut bytes).await.map_err(|_| malformed())?;
                if n == 0 && handshake { return Err(launch_error()); }
                if n == 0 || n as u64 > limit || bytes.last() != Some(&b'\n') { return Err(malformed()); }
                let reply = serde_json::from_slice(&bytes).map_err(|_| tool_failure(&bytes))?;
                if accept(&reply) { return Ok(reply); }
            }
        };
        tokio::select! { biased; _ = self.cancel.cancelled() => Err(stopped()), r = timeout(self.limit, run) => r.map_err(|_| timed_out())? }
    }
    pub async fn finish(mut self) -> Result<()> {
        drop(self.stdin.take());
        let run = async {
            let mut trailing = Vec::new();
            if (&mut self.stdout).take(LIMIT + 1).read_to_end(&mut trailing).await.map_err(|_| malformed())? > LIMIT as usize { return Err(malformed()); }
            if !self.reaper.child.wait().await.map_err(|_| malformed())?.success() { return Err(tool_failure(&trailing)); }
            if !trailing.is_empty() { return Err(malformed()); } Ok(())
        };
        tokio::select! { biased; _ = self.cancel.cancelled() => Err(stopped()), r = timeout(self.limit, run) => r.map_err(|_| timed_out())? }
    }
}
