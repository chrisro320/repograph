use super::{Result, malformed, stopped, timed_out, tool_failure};
#[cfg(target_os = "linux")]
use super::network::Broker;
use crate::error::Fault;
use axum::http::StatusCode;
use repograph_core::plugins::Program;
use serde::{Serialize, de::DeserializeOwned};
use std::{path::{Path, PathBuf}, time::Duration};
use tokio::{io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader}, time::timeout};
#[cfg(target_os = "linux")]
use std::{ffi::OsStr, os::unix::fs::DirBuilderExt};
#[cfg(unix)]
use std::process::Stdio;
#[cfg(unix)]
use tokio::process::{Child, Command};
#[cfg(unix)]
pub(super) use tokio::process::{ChildStdin, ChildStdout};
#[cfg(windows)]
mod windows;
#[cfg(windows)]
use windows::Child;
#[cfg(windows)]
pub(super) use tokio::net::windows::named_pipe::NamedPipeServer as ChildStdin;
#[cfg(windows)]
pub(super) type ChildStdout = ChildStdin;
#[cfg(any(not(target_os = "linux"), test))]
mod direct;
#[cfg(not(target_os = "linux"))]
pub(super) use direct::{is_first_party, require_bundle, sandbox_unavailable};
use tokio_util::sync::CancellationToken;

const LIMIT: u64 = 1024 * 1024;
const LAUNCH_FAILED: &str = "plugin_launch_failed";
#[cfg(target_os = "linux")]
pub(super) fn launch_error() -> Fault { Fault(StatusCode::BAD_GATEWAY, LAUNCH_FAILED, repograph_core::tr!("server.message_094").into()) }
#[cfg(not(target_os = "linux"))]
pub(super) fn launch_error() -> Fault { Fault(StatusCode::BAD_GATEWAY, LAUNCH_FAILED, repograph_core::tr!("server.windows_launch")) }

struct NodeRuntime { path: PathBuf, electron: bool }
impl NodeRuntime {
    fn from_env() -> Result<Option<Self>> {
        std::env::var_os("REPOGRAPH_NODE").map(|path| {
            let path = PathBuf::from(path);
            if !path.is_absolute() { return Err(launch_error()); }
            Ok(Self { path, electron: std::env::var_os("REPOGRAPH_NODE_ELECTRON").is_some_and(|v| v == "1") })
        }).transpose()
    }
}

pub(crate) enum Action<'a> { Describe, Models, Get, Set, Test(&'a Path), Rehome(&'a Path), Estimate, Classify { image: &'a Path }, DraftTaxonomy { images: &'a Path }, Rerank }
impl Action<'_> {
    pub const RERANK_TIMEOUT: Duration = Duration::from_secs(20);

    pub fn label_key(&self) -> &'static str {
        match self { Self::Describe => "server.message_095", Self::Models => "server.message_096", Self::Get => "server.message_097", Self::Set => "server.message_098", Self::Test(_) => "server.message_099", Self::Rehome(_) => "server.message_022", Self::Estimate => "server.message_100", Self::Classify { .. } => "server.message_101", Self::DraftTaxonomy { .. } => "server.message_102", Self::Rerank => "server.message_103" }
    }
}
#[cfg(target_os = "linux")]
fn executable(name: &str, root: &Path) -> Option<PathBuf> {
    let system = Path::new("/usr/bin").join(name);
    if name != "node" { return system.canonicalize().ok().filter(|p| !p.starts_with(root)); }
    std::env::split_paths(&std::env::var_os("PATH")?).filter(|dir| dir.is_absolute()).map(|dir| dir.join(name)).filter_map(|p| p.canonicalize().ok()).find(|p| p.is_file() && !p.starts_with(root))
}
#[cfg(target_os = "linux")]
pub(super) fn bind(cmd: &mut Command, mode: &str, from: impl AsRef<OsStr>, to: impl AsRef<OsStr>) { cmd.arg(mode).arg(from).arg(to); }
#[cfg(target_os = "linux")]
pub(super) fn isolated() -> Command {
    let mut cmd = Command::new("/usr/bin/bwrap");
    cmd.args(["--die-with-parent", "--new-session", "--unshare-all", "--cap-drop", "ALL"]);
    cmd
}
#[cfg(target_os = "linux")]
pub(super) fn package_base(cmd: &mut Command) {
    cmd.args(["--clearenv", "--setenv", "HOME", "/home/plugin", "--setenv", "PATH", "/usr/bin", "--setenv", "LANG", "C.UTF-8", "--dir", "/home/plugin", "--dir", "/usr/bin", "--symlink", "usr/bin", "/bin"]);
    for dir in ["/usr/lib", "/usr/lib64", "/usr/share", "/etc/ssl", "/etc/hosts", "/etc/resolv.conf", "/etc/nsswitch.conf", "/etc/ld.so.cache", "/etc/localtime"] { bind(cmd, "--ro-bind-try", dir, dir); }
    cmd.args(["--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64"]);
}
#[cfg(target_os = "linux")]
pub(super) fn entry(cmd: &mut Command, broker: Option<&Broker>) -> Result<()> {
    if let Some(broker) = broker {
        bind(cmd, "--ro-bind", broker.socket(), "/run/repograph-connect");
        bind(cmd, "--ro-bind", std::env::current_exe().map_err(|_| launch_error())?, "/run/repograph-plugin-host");
        cmd.args(["--", "/run/repograph-plugin-host"]);
    } else { cmd.arg("--"); }
    Ok(())
}
#[cfg(target_os = "linux")]
fn sandbox(p: &Program, action: &Action<'_>, root: &Path, broker: Option<&Broker>, lang: Option<&str>) -> Result<Command> {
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
    runner(&mut cmd, p, program, root, broker, lang)?;
    cmd.args(action_args(action, p.package.is_some()));
    Ok(cmd)
}

#[cfg(target_os = "linux")]
pub(super) fn runner(cmd: &mut Command, p: &Program, program: PathBuf, root: &Path, broker: Option<&Broker>, lang: Option<&str>) -> Result<()> {
    let node = if p.package.is_some() && matches!(p.id.as_str(), "decisions" | "pi-assistant") && p.path.extension().is_some_and(|ext| ext == "mjs") {
        NodeRuntime::from_env()?.map(|node| mount_node(cmd, node, root)).transpose()?
    } else { None };
    if p.package.is_some() && let Some(lang) = lang { cmd.args(["--setenv", "REPOGRAPH_LANG", lang]); }
    entry(cmd, broker)?;
    if let Some(executable) = node { cmd.arg(executable); }
    cmd.arg(program);
    Ok(())
}

#[cfg(target_os = "linux")]
fn mount_node(cmd: &mut Command, node: NodeRuntime, root: &Path) -> Result<PathBuf> {
    use repograph_core::thumbs::cache::ensure_outside;
    let path = node.path.canonicalize().map_err(|_| launch_error())?;
    ensure_outside(root, &path).map_err(|_| launch_error())?;
    if !path.is_file() { return Err(launch_error()); }
    let target = PathBuf::from(if node.electron { super::network::MOUNTED_ELECTRON } else { super::network::MOUNTED_NODE });
    bind(cmd, "--ro-bind", &path, &target);
    if node.electron {
        let parent = path.parent().ok_or_else(launch_error)?;
        let runtime = target.parent().ok_or_else(launch_error)?;
        for name in ["libffmpeg.so", "icudtl.dat", "v8_context_snapshot.bin", "snapshot_blob.bin"] {
            let source = parent.join(name);
            ensure_outside(root, &source).map_err(|_| launch_error())?;
            bind(cmd, "--ro-bind-try", source, runtime.join(name));
        }
        cmd.args(["--setenv", "ELECTRON_RUN_AS_NODE", "1"]);
    }
    Ok(target)
}

fn action_args(action: &Action<'_>, mapped: bool) -> Vec<std::ffi::OsString> {
    use std::ffi::OsString;
    let args = |values: &[&str]| values.iter().map(OsString::from).collect::<Vec<_>>();
    let file = |flags: &[&str], path: PathBuf| { let mut result = args(flags); result.push(path.into_os_string()); result };
    match action {
        Action::Estimate => args(&["estimate"]),
        Action::Classify { image } => file(&["classify", "--image"], if mapped { "/input/thumbnail".into() } else { image.join("thumbnail") }),
        Action::DraftTaxonomy { images } => file(&["draft_taxonomy", "--images"], if mapped { "/input".into() } else { images.to_path_buf() }),
        Action::Describe => args(&["describe"]),
        Action::Models => args(&["models"]),
        Action::Get => args(&["config", "get"]),
        Action::Set => args(&["config", "set"]),
        Action::Test(path) => file(&["test", "--image"], if mapped { "/input.png".into() } else { path.to_path_buf() }),
        Action::Rehome(dir) => file(&["rehome", "--image"], if mapped { "/input/thumbnail".into() } else { dir.join("thumbnail") }),
        Action::Rerank => args(&["rerank"]),
    }
}

pub(crate) struct Reaper {
    #[cfg(windows)]
    _job: windows::Job,
    child: Child,
    #[cfg(target_os = "linux")]
    _broker: Option<Broker>,
    #[cfg(all(unix, not(target_os = "linux")))]
    group: Option<rustix::process::Pid>,
    enforce_line_limit: bool,
}
#[cfg(unix)]
impl Drop for Reaper {
    fn drop(&mut self) {
        #[cfg(target_os = "linux")]
        let group = self.child.id().filter(|_| self.enforce_line_limit).and_then(|id| rustix::process::Pid::from_raw(id as i32));
        #[cfg(not(target_os = "linux"))]
        let group = self.group;
        if let Some(pid) = group { let _ = rustix::process::kill_process_group(pid, rustix::process::Signal::KILL); }
    }
}
pub struct Process { reaper: Reaper, stdin: Option<ChildStdin>, stdout: BufReader<ChildStdout>, limit: Duration, cancel: CancellationToken, locale: Option<repograph_core::i18n::Locale> }
impl Process {
    pub fn start(program: &Program, action: &Action<'_>, root: &Path, cancel: CancellationToken, locale: repograph_core::i18n::Locale) -> Result<Self> {
        if cancel.is_cancelled() { return Err(stopped()); }
        let limit = if matches!(action, Action::Rerank) { Action::RERANK_TIMEOUT } else { Duration::from_millis(program.timeout_ms) };
        #[cfg(target_os = "linux")]
        let mut process = {
            let broker = if matches!(action, Action::Describe | Action::Get) { None } else { Broker::for_program(program, limit).map_err(|_| launch_error())? };
            Self::spawn(sandbox(program, action, root, broker.as_ref(), Some(locale.tag()))?, limit, cancel, broker, false)?
        };
        #[cfg(not(target_os = "linux"))]
        let mut process = Self::direct(program, action_args(action, false), root, None, limit, cancel, false, locale)?;
        process.locale = program.accepts_locale.then_some(locale);
        Ok(process)
    }
    #[cfg(target_os = "linux")]
    pub(super) fn spawn(mut command: Command, limit: Duration, cancel: CancellationToken, broker: Option<Broker>, group: bool) -> Result<Self> {
        if group { command.process_group(0); }
        let mut child = command.current_dir("/").stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true).spawn().map_err(|_| launch_error())?;
        Ok(Self { stdin: child.stdin.take(), stdout: BufReader::new(child.stdout.take().expect("plugin stdin")), reaper: Reaper { child, _broker: broker, enforce_line_limit: group }, limit, cancel, locale: Some(repograph_core::i18n::current()) })
    }
    #[cfg(not(target_os = "linux"))]
    pub(super) fn direct(program: &Program, args: Vec<std::ffi::OsString>, root: &Path, temp: Option<&Path>, limit: Duration, cancel: CancellationToken, enforce_line_limit: bool, locale: repograph_core::i18n::Locale) -> Result<Self> {
        if cancel.is_cancelled() { return Err(stopped()); }
        let entry = direct::require_bundle(program)?;
        for dir in [entry, &program.settings, temp.unwrap_or(&program.settings)] {
            repograph_core::thumbs::cache::ensure_outside(root, dir).map_err(|_| launch_error())?;
        }
        let spec = direct::command(program, args, temp, root, locale)?;
        direct::create_settings(&program.settings)?;
        #[cfg(windows)]
        let (child, stdin, stdout, _job) = windows::spawn(&spec).map_err(|_| launch_error())?;
        #[cfg(all(unix, not(target_os = "linux")))]
        let (child, stdin, stdout) = {
            let mut command = Command::new(&spec.executable);
            let mut child = command.args(&spec.args).env_clear().envs(spec.env.iter().map(|(key, value)| (*key, value))).current_dir(&spec.cwd)
                .process_group(0).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null())
                .kill_on_drop(true).spawn().map_err(|_| launch_error())?;
            let stdin = child.stdin.take().expect("plugin stdin");
            let stdout = child.stdout.take().expect("plugin stdout");
            (child, stdin, stdout)
        };
        #[cfg(all(unix, not(target_os = "linux")))]
        let group = child.id().and_then(|id| rustix::process::Pid::from_raw(id as i32));
        let reaper = Reaper { child, enforce_line_limit,
            #[cfg(windows)]
            _job,
            #[cfg(all(unix, not(target_os = "linux")))]
            group,
        };
        Ok(Self { stdin: Some(stdin), stdout: BufReader::new(stdout), reaper, limit, cancel, locale: Some(locale) })
    }
    pub(super) fn with_locale(mut self, locale: repograph_core::i18n::Locale) -> Self {
        self.locale = Some(locale);
        self
    }
    pub(crate) fn into_parts(self) -> (ChildStdin, BufReader<ChildStdout>, Reaper) {
        (self.stdin.expect("plugin stdin"), self.stdout, self.reaper)
    }
    pub async fn once<T: DeserializeOwned>(mut self, input: &[u8]) -> Result<T> {
        let mut out = Vec::new();
        let mut stdin = self.stdin.take().expect("plugin stdin");
        let input = request_bytes(serde_json::from_slice(input).map_err(|_| malformed())?, self.locale)?;
        let run = async {
            tokio::try_join!(async move { stdin.write_all(&input).await.map_err(|_| malformed()) }, async {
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
        let mut bytes = request_bytes(serde_json::to_value(item).map_err(|_| malformed())?, self.locale)?;
        bytes.push(b'\n');
        if self.reaper.enforce_line_limit && bytes.len() as u64 > limit { return Err(Fault(StatusCode::BAD_REQUEST, "bad_request", repograph_core::tr!("server.message_104").into())); }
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

fn request_bytes(mut value: serde_json::Value, locale: Option<repograph_core::i18n::Locale>) -> Result<Vec<u8>> {
    let object = value.as_object_mut().ok_or_else(malformed)?;
    if let Some(locale) = locale { object.insert("locale".into(), locale.tag().into()); }
    else { object.remove("locale"); }
    serde_json::to_vec(&value).map_err(|_| malformed())
}

#[cfg(test)]
mod locale_tests {
    use super::request_bytes;
    use repograph_core::i18n::Locale;
    use serde_json::json;

    #[test]
    fn legacy_decisions_receives_only_its_original_request_fields() {
        for original in [json!({}), json!({"source": "local"}), json!({"model_order": ["local:test"], "expected_order": []})] {
            let bytes = request_bytes(original.clone(), None).unwrap();
            assert_eq!(serde_json::from_slice::<serde_json::Value>(&bytes).unwrap(), original);
        }
        assert_eq!(request_bytes(json!({"locale": "en"}), None).unwrap(), b"{}");
        assert!(request_bytes(json!([]), None).is_err());
    }

    #[test]
    fn requests_include_the_captured_locale() {
        for locale in [Locale::En, Locale::ZhCn, Locale::ZhTw] {
            let bytes = request_bytes(json!({"id": 4, "method": "run", "params": {}}), Some(locale)).unwrap();
            let request: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(request["locale"], locale.tag());
            assert_eq!(request["method"], "run");
        }
    }
}

#[cfg(all(test, target_os = "linux"))]
mod linux_tests;
