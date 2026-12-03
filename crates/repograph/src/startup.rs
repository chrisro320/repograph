use anyhow::Result;
use std::{
    io::{ErrorKind, Write},
    path::Path,
    process::{Command, Stdio},
};
pub fn serve(
    path: &Path,
    config: Option<&Path>,
    catalog: Option<&Path>,
    port: u16,
    host: &str,
    read_only: bool,
    no_open: bool,
) -> Result<()> {
    if host != "localhost" && host != "127.0.0.1" {
        eprintln!("repograph: ignoring --host {host}; binding to 127.0.0.1 only");
    }
    let root = repograph_core::scan::root(path)?;
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?
        .block_on(async move {
            let mut p = port;
            let listener = loop {
                match tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, p)).await {
                    Ok(l) => break l,
                    Err(e) if e.kind() == ErrorKind::AddrInUse && p < u16::MAX => p += 1,
                    Err(e) => return Err(e.into()),
                }
            };
            let p = listener.local_addr()?.port();
            let app = repograph_server::router(root, config, catalog, p, read_only)?;
            let url = format!("http://127.0.0.1:{p}");
            println!("{url}");
            std::io::stdout().flush()?;
            if !no_open
                && let Err(e) = Command::new("xdg-open")
                    .arg(&url)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()
            {
                eprintln!("repograph: open browser: {e}");
            }
            repograph_server::listen(listener, app).await?;
            Ok(())
        })
}
