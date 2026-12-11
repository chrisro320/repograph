use super::{NodeRuntime, Program, Result, launch_error};
use crate::error::Fault;
use axum::http::StatusCode;
use std::{ffi::{OsStr, OsString}, path::{Path, PathBuf}};

pub(in crate::plugins) fn is_first_party(id: &str, entry: &Path) -> bool {
    matches!((id, entry.file_name().and_then(OsStr::to_str)),
        ("decisions", Some("judge.mjs")) | ("pi-assistant", Some("assistant.mjs"))
        | ("code-symbols", Some("code-symbols" | "code-symbols.exe")))
}

pub(in crate::plugins) fn sandbox_unavailable() -> Fault {
    Fault(StatusCode::FORBIDDEN, "sandbox_unavailable", "Third-party extensions require the Linux sandbox. Only bundled Repograph extensions can run on macOS and Windows.".into())
}

pub(in crate::plugins) fn require_bundle(p: &Program) -> Result<&Path> {
    p.bundled_path.as_deref().filter(|path| p.package.is_some() && path.is_absolute() && is_first_party(&p.id, path))
        .ok_or_else(sandbox_unavailable)
}

pub(super) struct CommandSpec {
    pub executable: PathBuf,
    pub args: Vec<OsString>,
    pub env: Vec<(&'static str, OsString)>,
    pub cwd: PathBuf,
}

struct HostEnv<'a> {
    node: Option<NodeRuntime>,
    search_path: &'a OsStr,
    lang: &'a str,
    system_root: Option<OsString>,
    windows: bool,
}

fn spec(p: &Program, args: Vec<OsString>, temp: Option<&Path>, host: HostEnv<'_>) -> Result<CommandSpec> {
    let entry = require_bundle(p)?;
    let cwd = temp.unwrap_or(&p.settings).to_path_buf();
    let home = p.settings.as_os_str();
    let mut env = vec![("HOME", home.to_owned()), ("TMPDIR", cwd.as_os_str().to_owned()), ("REPOGRAPH_LANG", host.lang.into())];
    if host.windows {
        env.extend([("USERPROFILE", home.to_owned()), ("TEMP", cwd.as_os_str().to_owned()), ("TMP", cwd.as_os_str().to_owned())]);
        if let Some(root) = host.system_root { env.push(("SYSTEMROOT", root)); }
    }
    if p.id == "pi-assistant" {
        env.push(("PATH", host.search_path.to_owned()));
        env.push(("REPOGRAPH_PI_DIRECT", "1".into()));
    }
    let (executable, args) = if entry.extension().is_some_and(|ext| ext == "mjs") {
        let node = host.node.ok_or_else(launch_error)?;
        if node.electron { env.push(("ELECTRON_RUN_AS_NODE", "1".into())); }
        (node.path, std::iter::once(entry.as_os_str().to_owned()).chain(args).collect())
    } else { (entry.to_path_buf(), args) };
    Ok(CommandSpec { executable, args, env, cwd })
}

#[cfg(not(target_os = "linux"))]
pub(super) fn command(p: &Program, args: Vec<OsString>, temp: Option<&Path>, root: &Path) -> Result<CommandSpec> {
    use repograph_core::thumbs::cache::ensure_outside;
    let entry = require_bundle(p)?;
    let path = std::env::var_os("PATH").unwrap_or_default();
    let dirs: Vec<_> = std::env::split_paths(&path).filter(|p| p.is_absolute()).filter_map(|p| p.canonicalize().ok())
        .filter(|p| p.is_dir() && ensure_outside(root, p).is_ok()).collect();
    let node = if entry.extension().is_some_and(|ext| ext == "mjs") {
        let executable = |p: &Path| p.canonicalize().ok().filter(|p| p.is_file() && ensure_outside(root, p).is_ok());
        Some(if let Some(node) = NodeRuntime::from_env()? {
            NodeRuntime { path: executable(&node.path).ok_or_else(launch_error)?, ..node }
        } else {
            let name = if cfg!(windows) { "node.exe" } else { "node" };
            NodeRuntime { path: dirs.iter().find_map(|dir| executable(&dir.join(name))).ok_or_else(launch_error)?, electron: false }
        })
    } else { None };
    let search_path = std::env::join_paths(dirs).map_err(|_| launch_error())?;
    spec(p, args, temp, HostEnv { node, search_path: &search_path, lang: super::locale().unwrap_or("en"), system_root: std::env::var_os("SystemRoot"), windows: cfg!(windows) })
}

#[cfg(not(target_os = "linux"))]
pub(super) fn create_settings(path: &Path) -> Result<()> {
    let mut dirs = std::fs::DirBuilder::new();
    dirs.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut dirs, 0o700);
    dirs.create(path).map_err(|_| launch_error())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugins::{Action, process::action_args};

    fn runner(id: &str, entry: &str) -> Program {
        let absolute = std::env::current_dir().unwrap();
        let package = absolute.join("installed-copy");
        Program { id: id.into(), revision: "revision".into(), path: package.join(entry), timeout_ms: 1000,
            package: Some(package), bundled_path: Some(absolute.join("app resources").join(entry)), settings: absolute.join("private settings"),
            domains: Default::default(), endpoints: Default::default(), reads_items: false, writable_dirs: Default::default() }
    }

    #[test]
    fn bundled_script_runs_with_real_input_and_only_explicit_environment() {
        let p = runner("decisions", "judge.mjs");
        let node = p.settings.join("Repograph executable");
        let input = p.settings.join("input with spaces");
        let cmd = spec(&p, action_args(&Action::Classify { image: &input }, false), None, HostEnv {
            node: Some(NodeRuntime { path: node.clone(), electron: true }), search_path: OsStr::new("ignored-path"),
            lang: "zh-TW", system_root: Some("OS root".into()), windows: true,
        }).unwrap();
        assert_eq!(cmd.executable, node);
        assert_eq!(cmd.args, [p.bundled_path.unwrap().into_os_string(), "classify".into(), "--image".into(), input.join("thumbnail").into_os_string()]);
        assert_eq!(cmd.cwd, p.settings);
        let home = p.settings.into_os_string();
        assert_eq!(cmd.env, [("HOME", home.clone()), ("TMPDIR", home.clone()), ("REPOGRAPH_LANG", "zh-TW".into()),
            ("USERPROFILE", home.clone()), ("TEMP", home.clone()), ("TMP", home), ("SYSTEMROOT", "OS root".into()), ("ELECTRON_RUN_AS_NODE", "1".into())]);
    }

    #[test]
    fn native_extractor_does_not_use_node_and_keeps_project_argument() {
        let p = runner("code-symbols", "code-symbols.exe");
        let temp = p.settings.join("tmp");
        let project = p.settings.join("test project");
        let cmd = spec(&p, vec![project.clone().into_os_string()], Some(&temp), HostEnv {
            node: None, search_path: OsStr::new("ignored-path"), lang: "en", system_root: None, windows: false,
        }).unwrap();
        assert_eq!(cmd.executable, p.bundled_path.unwrap());
        assert_eq!(cmd.cwd, temp);
        assert_eq!(cmd.args, [project.into_os_string()]);
        assert_eq!(cmd.env, [("HOME", p.settings.into_os_string()), ("TMPDIR", temp.into_os_string()), ("REPOGRAPH_LANG", "en".into())]);
    }

    #[test]
    fn pi_gets_an_explicit_path_but_a_non_electron_node_does_not_get_electron_mode() {
        let p = runner("pi-assistant", "assistant.mjs");
        let cmd = spec(&p, vec![], None, HostEnv { node: Some(NodeRuntime { path: p.settings.join("node"), electron: false }),
            search_path: OsStr::new("filtered-path"), lang: "zh-CN", system_root: None, windows: false }).unwrap();
        assert!(cmd.env.contains(&("PATH", "filtered-path".into())));
        assert!(cmd.env.contains(&("REPOGRAPH_PI_DIRECT", "1".into())));
        assert!(!cmd.env.iter().any(|(k, _)| *k == "ELECTRON_RUN_AS_NODE"));
    }

    #[test]
    fn third_party_and_same_id_folder_install_are_refused() {
        let mut p = runner("other", "judge.mjs");
        let refuse = |p: &Program| {
            let e = require_bundle(p).unwrap_err();
            assert_eq!((e.0, e.1), (StatusCode::FORBIDDEN, "sandbox_unavailable"));
        };
        refuse(&p);
        p.id = "decisions".into();
        p.bundled_path = None;
        refuse(&p);
        p.package = None;
        refuse(&p);
    }
}
