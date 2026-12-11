use std::path::PathBuf;

pub fn git_program() -> Option<PathBuf> {
    #[cfg(target_os = "linux")]
    { Some(PathBuf::from("git")) }
    #[cfg(not(target_os = "linux"))]
    {
        let executable = if cfg!(windows) { "git.exe" } else { "git" };
        let from_path = std::env::var_os("PATH").into_iter().flat_map(|path| {
            std::env::split_paths(&path).collect::<Vec<_>>()
        });
        #[cfg(windows)]
        let from_path = from_path.chain(["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"].into_iter()
            .filter_map(std::env::var_os)
            .flat_map(|base| { let base = PathBuf::from(base); [base.join("Git/cmd"), base.join("Programs/Git/cmd")] }));
        from_path.filter(|dir| dir.is_absolute()).find_map(|dir| {
            let path = dir.join(executable).canonicalize().ok()?;
            #[cfg(target_os = "macos")]
            {
                if path == std::path::Path::new("/usr/bin/git") {
                    return developer_git();
                }
                use std::os::unix::fs::PermissionsExt;
                if path.metadata().ok()?.permissions().mode() & 0o111 == 0 { return None; }
            }
            path.is_file().then_some(path)
        })
    }
}

#[cfg(target_os = "macos")]
fn developer_git() -> Option<PathBuf> {
    let selected = std::process::Command::new("/usr/bin/xcode-select").arg("-p").output().ok()?;
    if !selected.status.success() { return None; }
    let root = std::path::Path::new(std::str::from_utf8(&selected.stdout).ok()?.trim_end());
    [root.join("usr/bin/git"), root.join("Toolchains/XcodeDefault.xctoolchain/usr/bin/git")]
        .into_iter().find(|candidate| candidate.is_file())
}
