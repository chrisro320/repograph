use super::process::{Event, Events, Message, Process};
use anyhow::Result;
use repograph_core::{
    error::{conflict, invalid, missing, unavailable},
    preview::{PreviewCandidate, PreviewCandidateState, PreviewRun, PreviewRunState, PreviewSession, PreviewShown, PreviewSwap, TrialFiles},
};
use std::{
    path::{Path, PathBuf},
    sync::{Arc, atomic::{AtomicU64, Ordering}},
    time::Duration,
};
use tokio::{sync::{mpsc, oneshot, watch}, task::JoinHandle, time::{Instant, sleep_until}};

const IDLE: Duration = Duration::from_secs(30);
const ORIGINAL: &str = "original";
const EXITED: &str = "場景預覽外掛已停止。請檢查外掛執行環境，再重新開啟預覽。";

pub enum Operation {
    Trial { target: String, candidate: String },
    Select { key: String },
}

pub enum Request {
    Show {
        operation: Operation,
        reply: oneshot::Sender<Result<Arc<PreviewSession>>>,
    },
    Apply {
        trial: u64,
        catalog: PathBuf,
        reply: oneshot::Sender<Result<PreviewSwap>>,
    },
    Undone {
        swap_id: String,
        acknowledged: oneshot::Sender<()>,
    },
}

type View = Option<Arc<PreviewSession>>;

pub struct Handle {
    pub frames: PathBuf,
    pub status: watch::Receiver<View>,
    pub requests: mpsc::Sender<Request>,
    activity: watch::Sender<Instant>,
    shutdown: Option<oneshot::Sender<()>>,
    task: JoinHandle<()>,
}

impl Handle {
    pub fn touch(&self) {
        self.activity.send_replace(Instant::now());
    }

    pub async fn close(&mut self) -> bool {
        let existed = self.status.borrow().is_some();
        self.shutdown.take();
        let _ = (&mut self.task).await;
        existed
    }
}

struct Session {
    process: Process,
    files: Option<TrialFiles>,
    events: Events,
    state: PreviewSession,
    applied_swap: Option<String>,
    status: watch::Sender<View>,
    versions: Arc<AtomicU64>,
}

pub async fn start(
    mut process: Process,
    events: Events,
    files: TrialFiles,
    scene: &Path,
    state: PreviewSession,
    versions: Arc<AtomicU64>,
) -> Result<(Handle, Arc<PreviewSession>)> {
    let frames = files.frames();
    process.send(Message::Open { workspace: &files.workspace, scene, frames: &frames }).await.map_err(|_| unavailable(EXITED))?;
    process.send(Message::Show { trial: 0, changed: &[] }).await.map_err(|_| unavailable(EXITED))?;
    let initial = Arc::new(state.clone());
    let (status, status_rx) = watch::channel(Some(initial.clone()));
    let (requests, inbox) = mpsc::channel(8);
    let (shutdown, closed) = oneshot::channel();
    let (activity, last_request) = watch::channel(Instant::now());
    let session = Session { process, files: Some(files), events, state, applied_swap: None, status, versions };
    let task = tokio::spawn(session.run(inbox, closed, last_request));
    Ok((Handle { frames, status: status_rx, requests, activity, shutdown: Some(shutdown), task }, initial))
}

impl Session {
    async fn run(mut self, mut inbox: mpsc::Receiver<Request>, mut closed: oneshot::Receiver<()>, mut last: watch::Receiver<Instant>) {
        let fatal = loop {
            let idle_at = *last.borrow_and_update() + IDLE;
            tokio::select! {
                biased;
                _ = &mut closed => break None,
                _ = last.changed() => (),
                _ = sleep_until(idle_at) => break None,
                line = self.events.next_line() => match line {
                    Ok(Some(line)) => {
                        if let Ok(event) = serde_json::from_str(&line)
                            && let Some(message) = self.event(event)
                        {
                            break Some(message);
                        }
                    }
                    _ => break Some(EXITED.into()),
                },
                _ = self.process.child.wait() => break Some(EXITED.into()),
                request = inbox.recv() => {
                    match request {
                        Some(Request::Show { operation, reply }) => {
                            if !self.execute(operation, reply).await { break Some(EXITED.into()) }
                        }
                        Some(Request::Apply { trial, catalog, reply }) => {
                            let _ = reply.send(self.apply(trial, catalog).await);
                            if self.files.is_none() { break Some(EXITED.into()) }
                        }
                        Some(Request::Undone { swap_id, acknowledged }) => {
                            if self.applied_swap.as_deref() == Some(swap_id.as_str()) {
                                self.applied_swap = None;
                                self.refresh_applicable();
                                self.publish();
                            }
                            let _ = acknowledged.send(());
                        }
                        None => break None,
                    }
                }
            }
        };
        drop(inbox);
        let failed = fatal.is_some();
        if failed {
            self.state.fatal = fatal;
            self.state.applicable = false;
            self.publish();
        }
        self.process.stop().await;
        let files = self.files.take();
        let _ = tokio::task::spawn_blocking(move || drop(files)).await;
        if failed {
            loop {
                let idle_at = *last.borrow_and_update() + IDLE;
                tokio::select! {
                    biased;
                    _ = &mut closed => break,
                    _ = last.changed() => (),
                    _ = sleep_until(idle_at) => break,
                }
            }
        }
        self.status.send_replace(None);
    }

    async fn execute(&mut self, operation: Operation, reply: oneshot::Sender<Result<Arc<PreviewSession>>>) -> bool {
        let result = self.prepare(operation).await;
        let (key, changed) = match result {
            Ok(value) => value,
            Err(e) => {
                let _ = reply.send(Err(e));
                return self.files.is_some();
            }
        };
        let trial = self.state.current.trial + 1;
        if self.process.send(Message::Show { trial, changed: changed.as_slice() }).await.is_err() {
            let _ = reply.send(Err(unavailable(EXITED)));
            return false;
        }
        let state = if changed.is_some() { PreviewRunState::Importing } else { PreviewRunState::Loading };
        self.state.current = PreviewRun { trial, key, state, message: None };
        self.state.applicable = false;
        self.applied_swap = None;
        let _ = reply.send(Ok(self.publish()));
        true
    }

    async fn apply(&mut self, trial: u64, catalog: PathBuf) -> Result<PreviewSwap> {
        if trial != self.state.current.trial || !self.state.applicable {
            return Err(stale_trial());
        }
        let candidate = self.state.candidates.iter()
            .find(|candidate| candidate.key == self.state.current.key).unwrap().clone();
        let scene = self.state.scene.clone();
        let files = self.files.take().unwrap();
        let (files, outcome) = tokio::task::spawn_blocking(move || {
            let outcome = files.apply(&catalog, &scene, &candidate);
            (files, outcome)
        }).await?;
        self.files = Some(files);
        let committed = outcome?;
        self.applied_swap = Some(committed.id().into());
        self.state.applicable = false;
        self.publish();
        committed.finish()
    }

    async fn prepare(&mut self, operation: Operation) -> Result<(String, Option<PathBuf>)> {
        let (key, sha, allowed) = match &operation {
            Operation::Select { key } if key == ORIGINAL => (Some(key.clone()), None, Vec::new()),
            Operation::Select { key } => {
                let candidate = self.state.candidates.iter().find(|candidate| &candidate.key == key)
                    .ok_or_else(|| invalid("找不到要預覽的候選檔。"))?;
                (Some(key.clone()), Some(candidate.sha256.clone()), Vec::new())
            }
            Operation::Trial { .. } => (None, None, self.state.target_extensions.clone()),
        };
        let mut files = self.files.take().unwrap();
        let (files, prepared) = tokio::task::spawn_blocking(move || {
            let prepared = match operation {
                Operation::Trial { target, candidate } => files.trial(&target, &candidate, &allowed).map(Prepared::Trial),
                Operation::Select { .. } => files.select(sha.as_deref()).map(Prepared::Select),
            };
            (files, prepared)
        }).await?;
        self.files = Some(files);
        match prepared? {
            Prepared::Select(changed) => Ok((key.unwrap(), changed)),
            Prepared::Trial(trial) => {
                self.state.target = Some(trial.target);
                self.state.original.sha256 = Some(trial.original_sha256);
                let candidates = &mut self.state.candidates;
                let key = if let Some(found) = candidates.iter().find(|c| c.sha256 == trial.candidate_sha256) {
                    found.key.clone()
                } else {
                    let key = candidate_key(candidates.len());
                    candidates.push(PreviewCandidate {
                        key: key.clone(), path: trial.candidate, sha256: trial.candidate_sha256,
                        state: PreviewCandidateState::Untried, message: None, still_trial: None,
                    });
                    key
                };
                Ok((key, Some(trial.changed)))
            }
        }
    }

    fn event(&mut self, event: Event) -> Option<String> {
        let (trial, state, message) = match event {
            Event::Importing { trial } => (trial, PreviewRunState::Importing, None),
            Event::Loading { trial } => (trial, PreviewRunState::Loading, None),
            Event::Ready { trial } => (trial, PreviewRunState::Ready, None),
            Event::Failed { trial, message } => (trial, PreviewRunState::Failed, Some(message)),
            Event::Fatal { message } => return Some(message),
        };
        let current = &mut self.state.current;
        if trial != current.trial || (state == current.state && message == current.message) {
            return None;
        }
        current.state = state;
        current.message = message;
        if state == PreviewRunState::Ready {
            self.state.shown = Some(PreviewShown { trial, key: current.key.clone() });
            if current.key == ORIGINAL {
                self.state.original.still_trial = Some(trial);
            }
        }
        if let Some(candidate) = self.state.candidates.iter_mut().find(|candidate| candidate.key == current.key) {
            match state {
                PreviewRunState::Ready => {
                    candidate.state = PreviewCandidateState::Ready;
                    candidate.message = None;
                    candidate.still_trial = Some(trial);
                }
                PreviewRunState::Failed => {
                    candidate.state = PreviewCandidateState::Failed;
                    candidate.message = current.message.clone();
                }
                _ => (),
            }
        }
        self.refresh_applicable();
        self.publish();
        None
    }

    fn refresh_applicable(&mut self) {
        self.state.applicable = !self.state.read_only && self.applied_swap.is_none()
            && self.state.current.state == PreviewRunState::Ready && self.state.current.key != ORIGINAL;
    }

    fn publish(&mut self) -> Arc<PreviewSession> {
        self.state.version = self.versions.fetch_add(1, Ordering::Relaxed) + 1;
        let view = Arc::new(self.state.clone());
        self.status.send_replace(Some(view.clone()));
        view
    }
}

enum Prepared {
    Trial(repograph_core::preview::PreparedTrial),
    Select(Option<PathBuf>),
}

fn candidate_key(mut index: usize) -> String {
    let mut chars = Vec::new();
    loop {
        chars.push(b'A' + (index % 26) as u8);
        if index < 26 { break }
        index = index / 26 - 1;
    }
    chars.reverse();
    String::from_utf8(chars).unwrap()
}

pub fn closed_session() -> anyhow::Error {
    missing("目前沒有場景預覽，請先開啟場景。")
}

pub fn stale_trial() -> anyhow::Error {
    conflict("目前的試換版本無法套用，請先選擇已載入的候選檔。")
}
