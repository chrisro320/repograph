use crate::error::Fault;
use anyhow::{Context, Result, ensure};
use axum::http::StatusCode;
use repograph_core::{
    catalog::CatalogStore,
    error::conflict,
    index::Index,
    manage::rehome::{self, RehomeInput},
    thumbs::cache,
};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{BufWriter, Write},
    path::Path,
    process::Stdio,
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process::{Child, Command},
    task::JoinHandle,
};

#[derive(Default, Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum State {
    #[default]
    Idle,
    Running,
    Done,
    Error,
}
#[derive(Default, Clone, Copy, Deserialize, Serialize)]
struct Progress {
    done: usize,
    total: usize,
    suggested: usize,
}
#[derive(Default, Clone, Serialize)]
pub(crate) struct Job {
    state: State,
    target: Option<String>,
    #[serde(flatten)]
    progress: Progress,
    error: Option<String>,
}

pub(crate) struct Judge {
    command: Option<Vec<String>>,
    job: Arc<Mutex<Job>>,
    monitor: Mutex<Option<JoinHandle<()>>>,
}
impl Judge {
    pub fn new(command: Option<&str>) -> Result<Self> {
        let command = command.map(|s| s.split_whitespace().map(str::to_owned).collect::<Vec<_>>());
        ensure!(
            command.as_ref().is_none_or(|c| !c.is_empty()),
            "--judge requires a program"
        );
        Ok(Self {
            command,
            job: Arc::default(),
            monitor: Mutex::default(),
        })
    }
    pub fn enabled(&self) -> bool {
        self.command.is_some()
    }
    pub fn current(&self) -> Job {
        self.job.lock().expect("judge job").clone()
    }
    pub fn start(
        &self,
        i: &Index,
        store: &CatalogStore,
        input: &RehomeInput,
        dir: &Path,
        port: u16,
    ) -> Result<Job> {
        let args = self.command.as_deref().ok_or_else(|| {
            Fault(
                StatusCode::NOT_IMPLEMENTED,
                "bad_request",
                "未設定 --judge 判讀程式".into(),
            )
        })?;
        let mut job = self.job.lock().expect("judge job");
        if job.state == State::Running {
            return Err(conflict("已有重新歸位工作正在執行"));
        }
        let (_, catalog) = store.read()?;
        let order = rehome::order(i, &catalog, input)?;
        let dir = dir.join("judge");
        cache::ensure_outside(&i.repo.root, &dir)?;
        fs::create_dir_all(&dir)?;
        let path = dir.join(format!(
            "{}.json",
            SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos()
        ));
        let mut writer = BufWriter::new(fs::File::create_new(&path)?);
        serde_json::to_writer(&mut writer, &order)?;
        writer.flush()?;
        let child = Command::new(&args[0])
            .args(&args[1..])
            .arg("--server")
            .arg(format!("http://127.0.0.1:{port}"))
            .arg("--job")
            .arg(path)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .context("launch --judge")?;
        *job = Job {
            state: State::Running,
            target: Some(order.target.id.clone()),
            progress: Progress {
                total: order.items.len(),
                ..Progress::default()
            },
            error: None,
        };
        *self.monitor.lock().expect("judge monitor") =
            Some(tokio::spawn(monitor(child, self.job.clone())));
        Ok(job.clone())
    }
}
impl Drop for Judge {
    fn drop(&mut self) {
        if let Some(task) = self.monitor.get_mut().expect("judge monitor").take() {
            task.abort();
        }
    }
}
async fn monitor(mut child: Child, job: Arc<Mutex<Job>>) {
    let mut stdout = BufReader::new(child.stdout.take().expect("piped stdout")).lines();
    let mut stderr = BufReader::new(child.stderr.take().expect("piped stderr")).lines();
    let mut last = None;
    let (status, _, _) = tokio::join!(
        child.wait(),
        async {
            while let Ok(Some(line)) = stdout.next_line().await {
                if let Ok(progress) = serde_json::from_str::<Progress>(&line) {
                    job.lock().expect("judge job").progress = progress;
                }
            }
        },
        async {
            while let Ok(Some(line)) = stderr.next_line().await {
                if !line.trim().is_empty() {
                    last = Some(line);
                }
            }
        }
    );
    let mut job = job.lock().expect("judge job");
    match status {
        Ok(s) if s.success() => job.state = State::Done,
        other => {
            job.state = State::Error;
            job.error = last.or_else(|| {
                Some(match other {
                    Ok(s) => s.to_string(),
                    Err(e) => e.to_string(),
                })
            });
        }
    }
}
