//! Build only read-only Git invocations. All options are supplied by core; request paths are separate arguments after --.
use crate::error::{DomainError, invalid, missing};
use anyhow::{Context, Result, bail};
use std::{ffi::OsStr, os::unix::ffi::OsStrExt, path::Path, process::Command};
pub(super) fn git_cmd(root: &Path, args: &[&str]) -> Result<Command> {
    let Some((&subcommand, _)) = args.split_first() else {
        return Err(invalid("missing Git subcommand"));
    };
    if !matches!(
        subcommand,
        "status" | "log" | "show" | "diff" | "diff-tree" | "rev-parse" | "ls-files" | "cat-file"
    ) {
        return Err(invalid(format!(
            "Git subcommand {subcommand:?} is not read-only allowlisted"
        )));
    }
    let mut cmd = Command::new("git");
    cmd.arg("-C")
        .arg(root)
        .args(["--no-optional-locks", "-c", "core.fsmonitor=false"])
        .args(args)
        .env("LC_ALL", "C")
        .env("GIT_NO_REPLACE_OBJECTS", "1")
        .env("GIT_PAGER", "cat")
        .env("GIT_LITERAL_PATHSPECS", "1")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_TERMINAL_PROMPT", "0");
    Ok(cmd)
}
pub(crate) fn command(root: &Path, args: &[&str]) -> Result<Vec<u8>> {
    let r = git_cmd(root, args)?.output().context("launch git")?;
    if !r.status.success() {
        bail!(
            "git {}: {}",
            args[0],
            String::from_utf8_lossy(&r.stderr).trim()
        );
    }
    Ok(r.stdout)
}
pub fn available(root: &Path) -> Result<bool> {
    let r = git_cmd(root, &["rev-parse", "--show-toplevel"])?
        .output()
        .context("launch git")?;
    if r.status.success() {
        // Git prints the OS path followed by one delimiter; whitespace/newlines may belong to the path.
        let path = r
            .stdout
            .strip_suffix(b"\n")
            .context("missing Git worktree path")?;
        return Ok(Path::new(OsStr::from_bytes(path)).canonicalize()? == root.canonicalize()?);
    }
    let msg = String::from_utf8_lossy(&r.stderr);
    if msg.contains("not a git repository") || msg.contains("must be run in a work tree") {
        Ok(false)
    } else {
        bail!("git rev-parse: {}", msg.trim())
    }
}
pub(crate) fn require(root: &Path) -> Result<()> {
    if available(root)? {
        Ok(())
    } else {
        Err(DomainError::NoGit.into())
    }
}
pub fn commit_id(root: &Path, rev: &str) -> Result<String> {
    if rev != "HEAD"
        && (!(4..=40).contains(&rev.len()) || !rev.bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return Err(invalid("expected HEAD or a 4–40 digit hex commit"));
    }
    require(root)?;
    let r = git_cmd(
        root,
        &[
            "rev-parse",
            "--verify",
            "--quiet",
            "--end-of-options",
            &format!("{rev}^{{commit}}"),
        ],
    )?
    .output()?;
    if r.status.success() {
        Ok(String::from_utf8(r.stdout)?.trim_end().into())
    } else {
        Err(missing(format!("commit {rev} not found")))
    }
}
pub(crate) fn head_exists(root: &Path) -> Result<bool> {
    let r = git_cmd(root, &["rev-parse", "--verify", "--quiet", "HEAD"])?.output()?;
    if r.status.success() {
        Ok(true)
    } else if r.status.code() == Some(1) {
        Ok(false)
    } else {
        bail!("git rev-parse: {}", String::from_utf8_lossy(&r.stderr))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::OsStr;
    #[test]
    fn git_runner_refuses_fetch_and_always_disables_optional_writes() {
        let root = Path::new(".");
        for cmd in ["fetch", "maintenance", "update-index", "-c"] {
            let err = git_cmd(root, &[cmd]).unwrap_err();
            assert!(matches!(
                err.downcast_ref::<DomainError>(),
                Some(DomainError::Invalid(_))
            ));
        }
        let cmd = git_cmd(root, &["ls-files", "-z", "--"]).unwrap();
        assert!(cmd.get_args().any(|a| a == "--no-optional-locks"));
        assert!(
            cmd.get_envs()
                .any(|(k, v)| k == "GIT_OPTIONAL_LOCKS" && v == Some(OsStr::new("0")))
        );
        assert!(
            cmd.get_envs()
                .any(|(k, v)| k == "GIT_NO_LAZY_FETCH" && v == Some(OsStr::new("1")))
        );
    }
}
