use crate::routes::tools::protocol::Program;
use anyhow::Result;
use repograph_core::{error::unavailable, preview::PreviewerDescription};
use rustix::{
    fs::{Mode, OFlags, open},
    process::{Pid, Signal, getpid, getppid, kill_process_group, set_parent_process_death_signal},
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::{fs::File, io, path::Path, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader, Lines},
    process::{Child, ChildStdin, ChildStdout, Command},
    time::timeout,
};

pub struct Process {
    group: Option<Pid>,
    pub child: Child,
    input: Option<ChildStdin>,
}

pub type Events = Lines<BufReader<ChildStdout>>;

const STOP_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Serialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Message<'a> {
    Open { workspace: &'a Path, scene: &'a Path, frames: &'a Path },
    Show { trial: u64, changed: &'a [std::path::PathBuf] },
    Close,
}

#[derive(Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum Event {
    Importing { trial: u64 },
    Loading { trial: u64 },
    Ready { trial: u64 },
    Failed { trial: u64, message: String },
    Fatal { message: String },
}

impl Process {
    fn spawn(cache: &Path, id: &str, program: &Program, mode: &str, args: &[&Path]) -> Result<Self> {
        let log = File::from(open(
            cache.join(format!("{id}.log")),
            OFlags::CREATE | OFlags::APPEND | OFlags::WRONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC,
            Mode::from_raw_mode(0o600),
        ).map_err(|_| unavailable("無法開啟場景預覽紀錄，請檢查快取目錄的權限。"))?);
        if !log.metadata()?.is_file() {
            return Err(unavailable("場景預覽紀錄不是一般檔案，請檢查快取目錄。"));
        }
        let parent = getpid();
        let mut command = Command::new(&program.path);
        command.process_group(0);
        unsafe {
            command.pre_exec(move || {
                set_parent_process_death_signal(Some(Signal::TERM))?;
                if getppid() != Some(parent) {
                    return Err(io::ErrorKind::Interrupted.into());
                }
                Ok(())
            });
        }
        let mut child = command
            .arg(mode)
            .args(args)
            .current_dir("/")
            .stdin(if mode == "session" { Stdio::piped() } else { Stdio::null() })
            .stdout(Stdio::piped())
            .stderr(Stdio::from(log))
            .spawn()
            .map_err(|_| unavailable("無法啟動場景預覽外掛。請檢查 tools.toml 的路徑、執行權限與執行環境。"))?;
        let group = child.id().and_then(|id| Pid::from_raw(id as i32));
        let input = child.stdin.take();
        Ok(Self { group, child, input })
    }

    pub async fn describe(cache: &Path, id: &str, program: &Program) -> Result<PreviewerDescription> {
        let malformed = || unavailable("場景預覽外掛未回傳有效的說明，請檢查外掛版本與執行環境。");
        let description: PreviewerDescription = Self::response(cache, id, program, "describe", &[], malformed).await?;
        if !description.valid() {
            return Err(malformed());
        }
        Ok(description)
    }

    pub async fn scenes(cache: &Path, id: &str, program: &Program, root: &Path, target: &Path) -> Result<Vec<String>> {
        #[derive(Deserialize)]
        struct Scenes {
            scenes: Vec<String>,
        }
        let response: Scenes = Self::response(cache, id, program, "scenes", &[root, target], || {
            unavailable("場景預覽外掛無法找出用到這個檔案的場景，請檢查外掛版本與執行環境。")
        }).await?;
        Ok(response.scenes)
    }

    async fn response<T: DeserializeOwned>(
        cache: &Path, id: &str, program: &Program, mode: &str, args: &[&Path],
        malformed: impl Fn() -> anyhow::Error,
    ) -> Result<T> {
        let mut process = Self::spawn(cache, id, program, mode, args)?;
        let result = timeout(Duration::from_millis(program.timeout_ms), async {
            const MAX: u64 = 1024 * 1024;
            let mut output = Vec::new();
            process.child.stdout.take().unwrap().take(MAX + 1).read_to_end(&mut output).await.map_err(|_| malformed())?;
            if output.len() as u64 > MAX || !process.child.wait().await.map_err(|_| malformed())?.success() {
                return Err(malformed());
            }
            serde_json::from_slice(&output).map_err(|_| malformed())
        }).await;
        process.kill_group();
        let _ = process.child.wait().await;
        result.map_err(|_| unavailable("場景預覽外掛未在時限內回應。請檢查外掛，或調整 tools.toml 的 timeout_ms。"))?
    }

    pub fn session(cache: &Path, id: &str, program: &Program) -> Result<(Self, Events)> {
        let mut process = Self::spawn(cache, id, program, "session", &[])?;
        let events = BufReader::new(process.child.stdout.take().unwrap()).lines();
        Ok((process, events))
    }

    pub async fn send(&mut self, message: Message<'_>) -> Result<()> {
        let mut bytes = serde_json::to_vec(&message)?;
        bytes.push(b'\n');
        timeout(STOP_TIMEOUT, self.input.as_mut().unwrap().write_all(&bytes)).await??;
        Ok(())
    }

    pub async fn stop(&mut self) {
        let _ = timeout(STOP_TIMEOUT, async {
            let _ = self.send(Message::Close).await;
            self.input.take();
            self.child.wait().await
        }).await;
        self.kill_group();
        let _ = self.child.wait().await;
    }

    fn kill_group(&mut self) {
        if let Some(group) = self.group.take() {
            let _ = kill_process_group(group, Signal::KILL);
        }
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        self.kill_group();
    }
}
