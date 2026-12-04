use crate::config::{LaunchTarget, resolve_project_name};
use anyhow::{Context, Result};
use std::{net::Ipv4Addr, time::Duration};
use tokio::{sync::oneshot, task::JoinHandle};

const DEFAULT_SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Clone, Debug)]
pub struct SessionInfo {
    pub port: u16,
    pub base_url: String,
    pub project_name: String,
    pub target: LaunchTarget,
}

pub struct RunningServer {
    pub info: SessionInfo,
    shutdown_tx: Option<oneshot::Sender<()>>,
    task: Option<JoinHandle<std::io::Result<()>>>,
}

impl RunningServer {
    pub async fn start(target: &LaunchTarget) -> Result<Self> {
        let normalized = target.normalized();
        let root = repograph_core::scan::root(&normalized.root).with_context(|| {
            format!("無法開啟專案資料夾：{}", normalized.root.display())
        })?;
        let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .await
            .context("無法在本機 127.0.0.1 分配可用連接埠")?;
        let port = listener
            .local_addr()
            .context("無法讀取本機監聽連接埠")?
            .port();
        let router = repograph_server::router(
            root.clone(),
            normalized.config.as_deref(),
            normalized.catalog.as_deref(),
            port,
            normalized.read_only,
            normalized.judge.as_deref(),
        )
        .context("初始化專案服務失敗")?;
        let project_name = resolve_project_name(&root, normalized.config.as_deref());
        let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();
        let task = tokio::spawn(async move {
            repograph_server::listen_with_shutdown(listener, router, async move {
                let _ = shutdown_rx.await;
            })
            .await
        });
        let info = SessionInfo {
            port,
            base_url: format!("http://127.0.0.1:{port}"),
            project_name,
            target: LaunchTarget { root, ..normalized },
        };
        Ok(Self {
            info,
            shutdown_tx: Some(shutdown_tx),
            task: Some(task),
        })
    }

    pub async fn shutdown(mut self, timeout: Duration) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(());
        }
        if let Some(mut handle) = self.task.take()
            && tokio::time::timeout(timeout, &mut handle).await.is_err()
        {
            handle.abort();
        }
    }
}

impl Drop for RunningServer {
    fn drop(&mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(());
        }
    }
}

#[derive(Default)]
pub struct ServerManager {
    active: Option<RunningServer>,
}

impl ServerManager {
    pub fn new() -> Self {
        Self { active: None }
    }

    pub fn active_info(&self) -> Option<&SessionInfo> {
        self.active.as_ref().map(|s| &s.info)
    }

    pub fn active_port(&self) -> Option<u16> {
        self.active.as_ref().map(|s| s.info.port)
    }

    /// Starts the new project's server BEFORE touching the currently running project.
    /// If the new project fails to boot, the previous project stays running untouched.
    pub async fn prepare_switch(&self, target: &LaunchTarget) -> Result<RunningServer> {
        RunningServer::start(target).await
    }

    /// Commits a prepared server as active and returns the previous server so the caller
    /// can gracefully shut it down after navigating the WebView to the new URL.
    pub fn commit_switch(&mut self, next: RunningServer) -> (SessionInfo, Option<RunningServer>) {
        let info = next.info.clone();
        let previous = self.active.replace(next);
        (info, previous)
    }

    pub async fn shutdown_current(&mut self) {
        if let Some(server) = self.active.take() {
            server.shutdown(DEFAULT_SHUTDOWN_TIMEOUT).await;
        }
    }
}

pub async fn shutdown_replaced(previous: Option<RunningServer>) {
    if let Some(server) = previous {
        server.shutdown(DEFAULT_SHUTDOWN_TIMEOUT).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    async fn http_get(port: u16, path: &str) -> String {
        let mut stream = tokio::net::TcpStream::connect((Ipv4Addr::LOCALHOST, port))
            .await
            .unwrap();
        let req = format!(
            "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
        );
        stream.write_all(req.as_bytes()).await.unwrap();
        let mut response = String::new();
        stream.read_to_string(&mut response).await.unwrap();
        response
    }

    #[tokio::test]
    async fn starts_in_process_server_switches_safely_and_releases_port_on_shutdown() {
        let dir = tempdir().unwrap();
        let repo_a = dir.path().join("project-alpha");
        let repo_b = dir.path().join("project-beta");
        fs::create_dir_all(&repo_a).unwrap();
        fs::create_dir_all(&repo_b).unwrap();
        fs::write(repo_a.join("README.md"), "# Alpha\n").unwrap();
        fs::write(repo_b.join("README.md"), "# Beta\n").unwrap();

        let mut manager = ServerManager::new();
        let target_a = LaunchTarget {
            root: repo_a.clone(),
            config: None,
            catalog: None,
            read_only: false,
            judge: None,
        };
        let server_a = manager.prepare_switch(&target_a).await.unwrap();
        let (info_a, prev) = manager.commit_switch(server_a);
        assert!(prev.is_none());
        assert_eq!(info_a.project_name, "project-alpha");

        let meta_a = http_get(info_a.port, "/api/meta").await;
        assert!(meta_a.starts_with("HTTP/1.1 200 OK"));
        assert!(meta_a.contains("project-alpha"));

        // Failing switch MUST leave Project A alive and serving!
        let bad_target = LaunchTarget {
            root: dir.path().join("does-not-exist"),
            config: None,
            catalog: None,
            read_only: false,
            judge: None,
        };
        assert!(manager.prepare_switch(&bad_target).await.is_err());
        assert_eq!(manager.active_port(), Some(info_a.port));
        assert!(http_get(info_a.port, "/api/meta").await.starts_with("HTTP/1.1 200 OK"));

        // Valid switch to Project B succeeds and shuts down Project A cleanly.
        let target_b = LaunchTarget {
            root: repo_b.clone(),
            config: None,
            catalog: None,
            read_only: true,
            judge: None,
        };
        let server_b = manager.prepare_switch(&target_b).await.unwrap();
        let (info_b, old_a) = manager.commit_switch(server_b);
        assert_ne!(info_a.port, info_b.port);
        assert_eq!(info_b.project_name, "project-beta");
        let meta_b = http_get(info_b.port, "/api/meta").await;
        assert!(meta_b.starts_with("HTTP/1.1 200 OK"));
        assert!(meta_b.contains("\"read_only\":true"));

        shutdown_replaced(old_a).await;
        assert_port_closed(info_a.port, "old project").await;

        manager.shutdown_current().await;
        assert_port_closed(info_b.port, "active project").await;
    }

    async fn assert_port_closed(port: u16, label: &str) {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
        loop {
            match tokio::net::TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await {
                Err(err) if err.kind() == std::io::ErrorKind::ConnectionRefused => return,
                Err(err) => {
                    panic!("{label} port {port} returned unexpected connect error: {err:?}");
                }
                Ok(stream) => {
                    drop(stream);
                    if tokio::time::Instant::now() >= deadline {
                        panic!("{label} port {port} is still accepting connections after shutdown");
                    }
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            }
        }
    }
}
