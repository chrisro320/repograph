use super::{Grant, Hello, WorkerError, breaker::{self, Event}, capabilities, exit_code, grant_error, invalid, sandbox, worker_fault};
use crate::{error::Fault, plugins::{malformed, process::{ChildStdin, ChildStdout, Reaper}, storage, timed_out}};
use anyhow::Result;
use axum::http::StatusCode;
use repograph_core::{cleanup::TxOperation, plugins::{Point, Program, Registry}, thumbs::cache::ensure_outside};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::HashMap, fs, path::{Path, PathBuf}, sync::{Arc, Mutex, atomic::{AtomicBool, AtomicU64, Ordering::SeqCst}}, time::{Duration, Instant}};
use tempfile::TempDir;
use tokio::{io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader}, sync::{Mutex as AsyncMutex, mpsc}, time::timeout};
use tokio_util::sync::CancellationToken;

const LIVE: usize = 2;
const LINE: u64 = 4 * 1024 * 1024;
const TEXT: usize = 64 * 1024;
const LINKS: usize = 50;
const GRACE: Duration = Duration::from_secs(3);
const CLOSE: Duration = Duration::from_secs(2);
const SWEEP: Duration = Duration::from_secs(15);
const WATCH: Duration = Duration::from_millis(250);

fn copy(f: &Fault) -> Fault { Fault(f.0, f.1, f.2.clone()) }
fn crashed() -> Fault { Fault(StatusCode::BAD_GATEWAY, "crashed", repograph_core::tr!("server.message_157").into()) }
fn closed() -> Fault { Fault(StatusCode::GONE, "closed", repograph_core::tr!("server.message_076").into()) }
fn revoked() -> Fault { Fault(StatusCode::CONFLICT, "stopped", repograph_core::tr!("server.message_158").into()) }
fn unresponsive() -> Fault { Fault(StatusCode::GATEWAY_TIMEOUT, "crashed", repograph_core::tr!("server.message_159").into()) }

fn private_dir(dir: &Path) -> std::io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(false);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(dir)
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Link {
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<u64>,
}

#[derive(Debug)]
pub enum TurnEvent { Delta(String), Rewind(u64), Status(String), Evidence(Vec<Link>) }

pub enum Outcome { Done { proposal: Option<Proposal>, incomplete: bool }, Cancelled }

pub struct TurnImage { pub bytes: Vec<u8>, pub ext: &'static str, pub mime: &'static str, pub label: String }

struct TurnDir(PathBuf);
impl Drop for TurnDir {
    fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); }
}

pub struct Proposal { pub summary: String, pub operations: Vec<TxOperation>, stage: PathBuf, _turn: TurnDir }
impl Proposal {
    pub fn dir(&self) -> &Path { &self.stage }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Usage { input: u64, output: u64, cache_read: u64, cache_write: u64 }

enum Incoming { Event(TurnEvent), Reply(Result<Value, WorkerError>) }

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Line { id: u64, event: Option<String>, data: Option<Value>, ok: Option<bool>, result: Option<Value>, error: Option<WorkerError> }

fn event(name: &str, data: Value) -> Option<TurnEvent> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Text { text: String }
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Links { links: Vec<Link> }
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Rewind { length: u64 }
    match name {
        "text_delta" => serde_json::from_value::<Text>(data).ok().filter(|t| t.text.len() <= TEXT).map(|t| TurnEvent::Delta(t.text)),
        "text_rewind" => serde_json::from_value::<Rewind>(data).ok().filter(|r| r.length <= u64::from(u32::MAX)).map(|r| TurnEvent::Rewind(r.length)),
        "status" => serde_json::from_value::<Text>(data).ok().filter(|t| t.text.chars().count() <= 200 && !t.text.chars().any(char::is_control)).map(|t| TurnEvent::Status(t.text)),
        "evidence_links" => serde_json::from_value::<Links>(data).ok().filter(|l| l.links.len() <= LINKS).map(|l| TurnEvent::Evidence(l.links)),
        _ => None,
    }
}

pub struct Session {
    pub id: String,
    pub plugin: String,
    pub label: String,
    pub topic: String,
    locale: repograph_core::i18n::Locale,
    root: PathBuf,
    program: Program,
    state: PathBuf,
    stage: PathBuf,
    _dir: TempDir,
    limit: Duration,
    idle: Duration,
    writer: AsyncMutex<ChildStdin>,
    next: AtomicU64,
    turns: AtomicU64,
    routes: Mutex<HashMap<u64, mpsc::UnboundedSender<Incoming>>>,
    busy: AtomicBool,
    used: Mutex<Instant>,
    turn: Mutex<Option<CancellationToken>>,
    dead: CancellationToken,
    reason: Mutex<Option<Fault>>,
}

struct Busy<'a>(&'a Session);
impl Drop for Busy<'_> {
    fn drop(&mut self) {
        *self.0.turn.lock().expect("assistant turn") = None;
        *self.0.used.lock().expect("assistant clock") = Instant::now();
        self.0.busy.store(false, SeqCst);
    }
}

impl Session {
    fn die(&self, fault: Fault) {
        self.reason.lock().expect("assistant state").get_or_insert(fault);
        self.dead.cancel();
    }
    fn fault(&self) -> Fault { self.reason.lock().expect("assistant state").as_ref().map_or_else(crashed, copy) }
    fn failed(&self) { let _ = breaker::update(&self.state, Event::Failure); }
    pub fn alive(&self) -> bool { !self.dead.is_cancelled() }
    pub fn busy(&self) -> bool { self.busy.load(SeqCst) }
    pub fn state(&self) -> &Path { &self.state }
    pub(crate) fn locale(&self) -> repograph_core::i18n::Locale { self.locale }
    pub fn grant(&self) -> Result<Grant> { Ok(Grant::new(self.root.clone(), Registry::for_project(&self.root)?, self.program.clone())) }
    pub fn cancel(&self) {
        if let Some(turn) = self.turn.lock().expect("assistant turn").as_ref() { turn.cancel(); }
    }
    async fn request(&self, method: &str, params: Value) -> Result<(u64, mpsc::UnboundedReceiver<Incoming>)> {
        #[cfg(target_os = "linux")]
        return self.write_request(method, params).await;
        #[cfg(not(target_os = "linux"))]
        tokio::select! {
            biased;
            _ = self.dead.cancelled() => Err(self.fault().into()),
            r = timeout(self.limit, self.write_request(method, params)) => match r {
                Ok(result) => result,
                Err(_) => { self.die(timed_out()); Err(timed_out().into()) }
            },
        }
    }
    async fn write_request(&self, method: &str, params: Value) -> Result<(u64, mpsc::UnboundedReceiver<Incoming>)> {
        if self.dead.is_cancelled() { return Err(self.fault().into()); }
        let mut writer = self.writer.lock().await;
        let id = self.next.fetch_add(1, SeqCst) + 1;
        let mut bytes = serde_json::to_vec(&json!({"id": id, "method": method, "params": params, "locale": self.locale.tag()}))?;
        bytes.push(b'\n');
        if bytes.len() as u64 > LINE { return Err(invalid(repograph_core::tr!("server.message_160")).into()); }
        let (tx, rx) = mpsc::unbounded_channel();
        self.routes.lock().expect("assistant routes").insert(id, tx);
        if writer.write_all(&bytes).await.is_err() || writer.flush().await.is_err() {
            self.die(crashed());
            return Err(self.fault().into());
        }
        Ok((id, rx))
    }
    async fn call(&self, method: &str, params: Value) -> Result<Value> {
        let (_, mut rx) = self.request(method, params).await?;
        let wait = async {
            match rx.recv().await {
                Some(Incoming::Reply(Ok(value))) => Ok(value),
                Some(Incoming::Reply(Err(e))) => Err(worker_fault(e)),
                Some(Incoming::Event(_)) => { self.die(malformed()); Err(malformed()) }
                None => Err(self.fault()),
            }
        };
        match timeout(self.limit, wait).await {
            Ok(result) => Ok(result?),
            Err(_) => { self.die(timed_out()); Err(timed_out().into()) }
        }
    }
    pub async fn send(&self, text: &str, context: Value, images: Vec<TurnImage>, events: mpsc::Sender<TurnEvent>) -> Result<Outcome> {
        if self.busy.swap(true, SeqCst) { return Err(Fault(StatusCode::CONFLICT, "conflict", repograph_core::tr!("server.message_083").into()).into()); }
        let _busy = Busy(self);
        let cancel = CancellationToken::new();
        *self.turn.lock().expect("assistant turn") = Some(cancel.clone());
        let turn = TurnDir(self.stage.join(format!("turn-{}", self.turns.fetch_add(1, SeqCst) + 1)));
        let (stage, shown) = (turn.0.join("stage"), turn.0.join("images"));
        for dir in [&turn.0, &stage, &shown] { private_dir(dir).map_err(|_| storage())?; }
        let mut attached = Vec::with_capacity(images.len());
        for (n, image) in images.into_iter().enumerate() {
            let file = shown.join(format!("{}.{}", n + 1, image.ext));
            tokio::fs::write(&file, &image.bytes).await.map_err(|_| storage())?;
            attached.push(json!({"file": file, "mime": image.mime, "label": image.label}));
        }
        #[cfg(windows)]
        let stage = stage.canonicalize().map_err(|_| storage())?;
        let mut params = json!({"text": text, "context": context, "stage_dir": stage});
        if !attached.is_empty() { params["images"] = Value::Array(attached); }
        #[cfg(target_os = "linux")]
        let (id, mut rx) = self.request("send_message", params).await?;
        #[cfg(not(target_os = "linux"))]
        let (id, mut rx) = tokio::select! {
            biased;
            _ = cancel.cancelled() => { self.die(unresponsive()); return Ok(Outcome::Cancelled); }
            _ = events.closed() => { self.die(closed()); return Ok(Outcome::Cancelled); }
            r = self.request("send_message", params) => r?,
        };
        loop {
            let next = tokio::select! {
                biased;
                _ = self.dead.cancelled() => return Err(self.fault().into()),
                _ = cancel.cancelled() => return Ok(self.abort(id, rx).await),
                _ = events.closed() => return Ok(self.abort(id, rx).await),
                next = timeout(self.limit, rx.recv()) => next,
            };
            match next {
                Err(_) => { self.die(timed_out()); self.failed(); return Err(timed_out().into()); }
                Ok(None) => return Err(self.fault().into()),
                Ok(Some(Incoming::Event(e))) => if events.send(e).await.is_err() { return Ok(self.abort(id, rx).await) },
                Ok(Some(Incoming::Reply(Ok(result)))) => {
                    #[derive(Deserialize)]
                    #[serde(deny_unknown_fields)]
                    struct Reply { #[serde(default)] summary: String, operations: Vec<TxOperation>, #[serde(default)] incomplete: bool, usage: Option<Usage> }
                    let Ok(Reply { summary, operations, incomplete, usage }) = serde_json::from_value(result) else { self.die(malformed()); self.failed(); return Err(malformed().into()) };
                    let _ = breaker::update(&self.state, Event::Success);
                    if let Some(u) = usage {
                        eprintln!("repograph: assistant {} turn tokens input={} cache_read={} cache_write={} output={}", self.plugin, u.input, u.cache_read, u.cache_write, u.output);
                    }
                    let proposal = (!operations.is_empty()).then_some(Proposal { summary, operations, stage, _turn: turn });
                    return Ok(Outcome::Done { proposal, incomplete });
                }
                Ok(Some(Incoming::Reply(Err(e)))) if e.code == "cancelled" => return Ok(Outcome::Cancelled),
                Ok(Some(Incoming::Reply(Err(e)))) => {
                    let fault = worker_fault(e);
                    if fault.0.is_server_error() { self.failed(); }
                    if fault.1 == "plugin_protocol" { self.die(malformed()); }
                    return Err(fault.into());
                }
            }
        }
    }
    async fn abort(&self, id: u64, mut rx: mpsc::UnboundedReceiver<Incoming>) -> Outcome {
        let acknowledged = async {
            if self.request("cancel_turn", json!({"turn": id})).await.is_err() { return false; }
            loop {
                match rx.recv().await {
                    Some(Incoming::Reply(_)) => return true,
                    Some(Incoming::Event(_)) => (),
                    None => return false,
                }
            }
        };
        if !matches!(timeout(GRACE, acknowledged).await, Ok(true)) { self.die(unresponsive()); }
        Outcome::Cancelled
    }
    async fn shutdown(&self) {
        if self.alive() {
            self.reason.lock().expect("assistant state").get_or_insert_with(closed);
            let _ = timeout(CLOSE, self.call("session_close", json!({}))).await;
        }
        self.die(closed());
    }
}

async fn read(s: &Session, mut out: BufReader<ChildStdout>) -> Fault {
    let mut buf = Vec::new();
    loop {
        buf.clear();
        match (&mut out).take(LINE + 1).read_until(b'\n', &mut buf).await {
            Ok(0) | Err(_) => return crashed(),
            Ok(n) if n as u64 > LINE || buf.last() != Some(&b'\n') => return malformed(),
            Ok(_) => (),
        }
        let Ok(line) = serde_json::from_slice::<Line>(&buf) else { return malformed() };
        if line.id == 0 || line.id > s.next.load(SeqCst) { return malformed(); }
        let incoming = match (line.event, line.data, line.ok, line.result, line.error) {
            (Some(name), Some(data), None, None, None) => match event(&name, data) { Some(e) => Incoming::Event(e), None => return malformed() },
            (None, None, Some(true), Some(result), None) if result.is_object() => Incoming::Reply(Ok(result)),
            (None, None, Some(false), None, Some(error)) => Incoming::Reply(Err(error)),
            _ => return malformed(),
        };
        let mut routes = s.routes.lock().expect("assistant routes");
        let route = if matches!(incoming, Incoming::Reply(_)) { routes.remove(&line.id) } else { routes.get(&line.id).cloned() };
        if let Some(tx) = route { let _ = tx.send(incoming); }
    }
}

async fn watch(s: &Session, registry: &Arc<Registry>) -> Fault {
    loop {
        tokio::time::sleep(WATCH).await;
        let (registry, program) = (registry.clone(), s.program.clone());
        if !matches!(tokio::task::spawn_blocking(move || registry.permits(&program)).await, Ok(Ok(true))) { return revoked(); }
    }
}

fn supervise(session: Arc<Session>, stdout: BufReader<ChildStdout>, reaper: Reaper, registry: Arc<Registry>) {
    tokio::spawn(async move {
        let s = &session;
        tokio::select! {
            fault = read(s, stdout) => s.die(fault),
            fault = watch(s, &registry) => s.die(fault),
            _ = s.dead.cancelled() => (),
        }
        drop(reaper);
        s.routes.lock().expect("assistant routes").clear();
    });
}

pub struct Sessions {
    root: PathBuf,
    registry: Arc<Registry>,
    list: Mutex<Vec<Arc<Session>>>,
    opening: AsyncMutex<()>,
    sweeper: AtomicBool,
}

impl Sessions {
    pub fn new(root: &Path) -> Result<Arc<Self>> {
        let root = root.canonicalize()?;
        Ok(Arc::new(Self { registry: Arc::new(Registry::for_project(&root)?), root, list: Mutex::default(), opening: AsyncMutex::new(()), sweeper: AtomicBool::new(false) }))
    }
    pub fn get(&self, id: &str) -> Option<Arc<Session>> {
        self.list.lock().expect("assistant sessions").iter().find(|s| s.id == id && s.alive()).cloned()
    }
    pub fn live(&self) -> usize { self.list.lock().expect("assistant sessions").iter().filter(|s| s.alive()).count() }
    pub async fn close(&self, id: &str) -> bool {
        let found = {
            let mut list = self.list.lock().expect("assistant sessions");
            list.iter().position(|s| s.id == id).map(|at| list.remove(at))
        };
        let Some(session) = found else { return false };
        session.shutdown().await;
        true
    }
    pub async fn close_topic(&self, topic: &str) {
        let _opening = self.opening.lock().await;
        let found: Vec<_> = {
            let mut list = self.list.lock().expect("assistant sessions");
            let (gone, keep) = std::mem::take(&mut *list).into_iter().partition(|s| s.topic == topic);
            *list = keep;
            gone
        };
        for session in found { session.shutdown().await; }
    }
    pub async fn close_all(&self) {
        let _opening = self.opening.lock().await;
        let all = std::mem::take(&mut *self.list.lock().expect("assistant sessions"));
        for session in all { session.shutdown().await; }
    }
    pub async fn sweep(&self, now: Instant) {
        let stale: Vec<_> = {
            let mut list = self.list.lock().expect("assistant sessions");
            let (keep, stale) = std::mem::take(&mut *list).into_iter().partition(|s| s.alive() && (s.busy() || *s.used.lock().expect("assistant clock") + s.idle > now));
            *list = keep;
            stale
        };
        for session in stale { session.shutdown().await; }
    }
    fn sweep_later(self: &Arc<Self>) {
        if self.sweeper.swap(true, SeqCst) { return; }
        let weak = Arc::downgrade(self);
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(SWEEP).await;
                let Some(sessions) = weak.upgrade() else { return };
                sessions.sweep(Instant::now()).await;
            }
        });
    }
    pub async fn open(self: &Arc<Self>, plugin: &str, revision: &str, read_only: bool, topic: &str, work: PathBuf) -> Result<Arc<Session>> {
        let locale = repograph_core::i18n::current();
        self.sweep_later();
        let _opening = self.opening.lock().await;
        let (registry, root, id, revision) = (self.registry.clone(), self.root.clone(), plugin.to_owned(), revision.to_owned());
        let (info, resolved, state) = tokio::task::spawn_blocking(move || -> Result<_> {
            let info = registry.assistants()?.into_iter().find(|a| a.plugin == id).ok_or_else(|| invalid(repograph_core::tr!("server.message_077")))?;
            if info.revision != revision { return Err(Fault(StatusCode::CONFLICT, "conflict", repograph_core::tr!("server.message_161").into()).into()); }
            let resolved = registry.resolve_point(&id, Point::Assistant, &capabilities()).map_err(grant_error)?;
            #[cfg(not(target_os = "linux"))]
            crate::plugins::process::require_bundle(&resolved.program)?;
            let state = registry.runtime_dir(&id);
            ensure_outside(&root, &state).map_err(|_| storage())?;
            Ok((info, resolved, state))
        }).await??;
        let existing = self.list.lock().expect("assistant sessions").iter().find(|s| s.topic == topic && s.alive()).cloned();
        if let Some(session) = existing {
            if session.plugin == plugin { return Ok(session); }
            self.close(&session.id).await;
        }
        let evicted = {
            let mut list = self.list.lock().expect("assistant sessions");
            list.retain(|s| s.alive());
            if list.len() < LIVE { None } else {
                let idle = list.iter().enumerate().filter(|(_, s)| !s.busy()).min_by_key(|(_, s)| *s.used.lock().expect("assistant clock")).map(|(at, _)| at);
                let Some(at) = idle else { return Err(Fault(StatusCode::TOO_MANY_REQUESTS, "busy", repograph_core::tr!("server.message_162").into()).into()) };
                Some(list.remove(at))
            }
        };
        if let Some(old) = evicted { old.shutdown().await; }
        fs::create_dir_all(&state).map_err(|_| storage())?;
        breaker::update(&state, Event::Admit)?;
        let dir = tempfile::Builder::new().prefix("session-").tempdir_in(&state).map_err(|_| storage())?;
        let stage = dir.path().join("stage");
        private_dir(&stage).map_err(|_| storage())?;
        let (process, project) = sandbox::session(&self.root, &resolved, &stage, &work, CancellationToken::new(), locale).inspect_err(|_| { let _ = breaker::update(&state, Event::Failure); })?;
        let (stdin, stdout, reaper) = process.into_parts();
        let session = Arc::new(Session {
            id: dir.path().file_name().and_then(|n| n.to_str()).expect("session name").to_owned(),
            plugin: info.plugin, label: info.label, topic: topic.to_owned(), locale, root: self.root.clone(), program: resolved.program.clone(), state, stage,
            _dir: dir, limit: Duration::from_millis(resolved.program.timeout_ms), idle: Duration::from_secs(info.idle_timeout_sec.into()),
            writer: AsyncMutex::new(stdin), next: AtomicU64::new(0), turns: AtomicU64::new(0), routes: Mutex::default(), busy: AtomicBool::new(false),
            used: Mutex::new(Instant::now()), turn: Mutex::new(None), dead: CancellationToken::new(), reason: Mutex::new(None),
        });
        supervise(session.clone(), stdout, reaper, self.registry.clone());
        let started = async {
            let (required, optional) = resolved.manifest.as_deref().map(|m| (m.required_capabilities.clone(), m.optional_capabilities.clone())).unwrap_or_default();
            let hello = session.call("handshake", json!({"protocol_version": 1, "required_capabilities": required, "optional_capabilities": optional})).await?;
            let hello: Hello = serde_json::from_value(hello).map_err(|_| malformed())?;
            if hello.protocol_version != 1 || !required.is_subset(&hello.capabilities) { return Err(invalid(repograph_core::tr!("server.message_163")).into()); }
            session.call("session_open", json!({"project_root": project, "session_dir": work, "read_only": read_only, "conversation": topic})).await?;
            anyhow::Ok(())
        }.await;
        if let Err(e) = started {
            if exit_code(&e) == 5 { session.failed(); }
            session.die(crashed());
            return Err(e);
        }
        self.list.lock().expect("assistant sessions").push(session.clone());
        Ok(session)
    }
}
