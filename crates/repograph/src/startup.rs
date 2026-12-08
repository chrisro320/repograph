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
                && let Err(e) = Command::new("xdg-open")
                    .arg(&url)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()
            {
                eprintln!("repograph: open browser: {e}");
            }
            let mut term =
                tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
            tokio::select! {
                r = repograph_server::listen(listener, app) => r?,
                r = tokio::signal::ctrl_c() => r?,
                _ = term.recv() => (),
            }
            Ok(())
        })
}
