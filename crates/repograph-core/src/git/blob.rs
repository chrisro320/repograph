use super::runner::{commit_id, git_cmd};
use crate::error::missing;
use anyhow::{Result, ensure};
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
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
pub(super) fn private_object(root: &Path, oid: &str) -> Result<bool> {
    let mut child = git_cmd(root, &["cat-file", "blob", oid])?
        .stdout(Stdio::piped()).stderr(Stdio::null()).spawn()?;
    let mut pipe = child.stdout.take().expect("piped output");
    let mut eof = false;
    let key = crate::scan::private_stream(|buf| {
        let n = pipe.read(buf)?;
        eof = n == 0;
        Ok(n)
    }, || {
        let bytes = super::runner::command(root, &["cat-file", "-s", oid]).map_err(std::io::Error::other)?;
        std::str::from_utf8(&bytes).map_err(std::io::Error::other)?
            .trim().parse().map_err(std::io::Error::other)
    });
    drop(pipe);
    if !eof { let _ = child.kill(); }
    let status = child.wait()?;
    let key = key?;
    ensure!(!eof || status.success(), crate::tr!("git.header_failed"));
    Ok(key)
}

pub fn blob(root: &Path, rev: &str, p: &str) -> Result<(File, String)> {
    let commit = commit_id(root, rev)?;
    let oid = object(root, &commit, p)?.ok_or_else(|| missing(p))?;
    if private_object(root, &oid)? {
        return Err(missing(crate::tr!("git.private_preview")));
    }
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
