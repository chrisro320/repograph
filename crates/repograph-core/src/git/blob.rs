use super::runner::{commit_id, git_cmd};
use crate::error::missing;
use anyhow::{Result, ensure};
use std::{
    fs::File,
    io::{Seek, SeekFrom},
    path::Path,
    process::Stdio,
};
pub(super) fn object(root: &Path, id: &str, p: &str) -> Result<Option<String>> {
    let spec = format!("{id}:{p}");
    let r = git_cmd(
        root,
        &[
            "rev-parse",
            "--quiet",
            "--verify",
            "--end-of-options",
            &spec,
        ],
    )?
    .output()?;
    if !r.status.success() {
        return Ok(None);
    }
    let oid = String::from_utf8(r.stdout)?.trim_end().to_owned();
    let ty = super::runner::command(root, &["cat-file", "-t", &oid])?;
    Ok((ty == b"blob\n").then_some(oid))
}
pub fn blob(root: &Path, rev: &str, p: &str) -> Result<(File, String)> {
    let commit = commit_id(root, rev)?;
    let oid = object(root, &commit, p)?.ok_or_else(|| missing(p))?;
    // An anonymous seekable spool gives ranges and backpressure without keeping a large historical video in RAM.
    let mut file = tempfile::tempfile()?;
    let out = git_cmd(root, &["cat-file", "blob", &oid])?
        .stdout(Stdio::from(file.try_clone()?))
        .output()?;
    ensure!(
        out.status.success(),
        "git cat-file: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    file.seek(SeekFrom::Start(0))?;
    Ok((file, oid))
}
