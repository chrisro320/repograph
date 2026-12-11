use anyhow::Result;
use std::{
    io::{ErrorKind, Write},
    path::Path,
    process::{Command, Stdio},
};
pub fn serve(
    args: &crate::cli::ServeArgs,
    config: Option<&Path>,
    catalog: Option<&Path>,
) -> Result<()> {
    if args.host != "localhost" && args.host != "127.0.0.1" {
        eprintln!(
            "repograph: ignoring --host {}; binding to 127.0.0.1 only",
            args.host
        );
    }
    let root = repograph_core::scan::root(&args.path)?;
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?
        .block_on(async move {
            let mut p = args.port;
            let listener = loop {
                match tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, p)).await {
                    Ok(l) => break l,
                    Err(e) if e.kind() == ErrorKind::AddrInUse && p < u16::MAX => p += 1,
                    Err(e) => return Err(e.into()),
                }
            };
            let p = listener.local_addr()?.port();
            let app = match repograph_server::Places::locate().filter(|_| !args.single_project) {
                Some(places) => repograph_server::workspace(
                    root,
                    config,
                    catalog,
                    p,
                    args.read_only,
                    args.judge.as_deref(),
                    places,
                )?,
                None => repograph_server::router(
                    root,
                    config,
                    catalog,
                    p,
                    args.read_only,
                    args.judge.as_deref(),
                )?,
            };
            let url = format!("http://127.0.0.1:{p}");
            println!("{url}");
            std::io::stdout().flush()?;
            if !args.no_open
                && let Err(e) = open_url(&url)
            {
                eprintln!("repograph: open browser: {e}");
            }
            let termination = termination()?;
            tokio::select! {
                r = repograph_server::listen(listener, app) => r?,
                r = tokio::signal::ctrl_c() => r?,
                _ = termination => (),
            }
            Ok(())
        })
}

fn open_url(url: &str) -> std::io::Result<()> {
    #[cfg(target_os = "linux")]
    let mut cmd = Command::new("xdg-open");
    #[cfg(target_os = "macos")]
    let mut cmd = Command::new("/usr/bin/open");
    #[cfg(windows)]
    let mut cmd = {
        let mut cmd = Command::new("rundll32.exe");
        cmd.arg("url.dll,FileProtocolHandler");
        cmd
    };
    cmd.arg(url).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn()?;
    Ok(())
}

#[cfg(unix)]
fn termination() -> std::io::Result<impl Future<Output = ()>> {
    use tokio::signal::unix::{SignalKind, signal};
    let mut term = signal(SignalKind::terminate())?;
    Ok(async move { term.recv().await; })
}

#[cfg(windows)]
fn termination() -> std::io::Result<impl Future<Output = ()>> {
    Ok(std::future::pending::<()>())
}
