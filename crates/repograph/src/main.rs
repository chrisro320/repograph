mod cli;
mod outline;
mod startup;

use std::process::ExitCode;

fn main() -> ExitCode {
    #[cfg(target_os = "linux")]
    let mut args = std::env::args_os();
    #[cfg(target_os = "linux")]
    let result = if args.next().as_deref() == Some(std::ffi::OsStr::new("/run/repograph-plugin-host")) {
        run_plugin_host(args)
    } else { cli::run() };
    #[cfg(not(target_os = "linux"))]
    let result = cli::run();
    match result {
        Ok(code) => code,
        Err(error)
            if error
                .downcast_ref::<std::io::Error>()
                .is_some_and(|e| e.kind() == std::io::ErrorKind::BrokenPipe) =>
        {
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("repograph: {error:#}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(target_os = "linux")]
fn run_plugin_host(mut args: impl Iterator<Item = std::ffi::OsString>) -> anyhow::Result<ExitCode> {
    let program = std::path::PathBuf::from(args.next().ok_or_else(|| anyhow::anyhow!(repograph_core::tr!("cli.message_210")))?);
    anyhow::ensure!(program.starts_with("/plugin") && program.components().all(|c| !matches!(c, std::path::Component::ParentDir)), repograph_core::tr!("cli.message_211"));
    Ok(tokio::runtime::Builder::new_current_thread().enable_all().build()?.block_on(repograph_server::run_bridge(&program, args))?)
}
