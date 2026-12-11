#[path = "../repograph-core/src/platform/git.rs"]
mod git_program;

use chrono::Utc;
use std::{path::Path, process::Command};

fn git(args: &[&str]) -> Option<String> {
    let output = Command::new(git_program::git_program()?)
        .current_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/../.."))
        .arg("--no-optional-locks")
        .args(args)
        .output()
        .ok()?;
    output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).into_owned())
}

fn watch_git_inputs() {
    for name in ["HEAD", "index", "refs", "packed-refs"] {
        if let Some(path) = git(&["rev-parse", "--path-format=absolute", "--git-path", name]) {
            let path = path.trim_end();
            if Path::new(path).exists() {
                println!("cargo:rerun-if-changed={path}");
            }
        }
    }
    if let Some(paths) = git(&["ls-files", "-z", "--cached", "--others", "--exclude-standard"]) {
        for path in paths
            .split_terminator('\0')
            .filter(|path| !path.contains(['\n', '\r']))
        {
            println!("cargo:rerun-if-changed=../../{path}");
        }
    }
}

fn main() {
    println!("cargo:rerun-if-changed=../../web/dist");
    let mut label = env!("CARGO_PKG_VERSION").to_owned();
    if Path::new("../../.git").exists() {
        if Path::new("../../.git").is_file() {
            println!("cargo:rerun-if-changed=../../.git");
        }
        watch_git_inputs();
        if let Some(commit) = git(&["rev-parse", "--short=7", "HEAD"]) {
            let commit = commit.trim();
            println!("cargo:rustc-env=REPOGRAPH_BUILD_COMMIT={commit}");
            label.push_str(&format!(" ({commit})"));
        }
        if let Some(status) = git(&["status", "--porcelain"]) {
            let dirty = !status.is_empty();
            println!("cargo:rustc-env=REPOGRAPH_BUILD_DIRTY={dirty}");
            if dirty {
                label.push_str(" [uncommitted changes]");
            }
        }
    }
    let date = Utc::now().format("%Y-%m-%d");
    println!("cargo:rustc-env=REPOGRAPH_BUILD_DATE={date}");
    println!("cargo:rustc-env=REPOGRAPH_VERSION_LABEL={label} (built {date})");
}
