use super::*;

fn program(package: Option<PathBuf>, path: PathBuf, settings: PathBuf) -> Program {
    Program { id: "boundary-test".into(), revision: "test".into(), path, timeout_ms: 1000, package, bundled_path: None, settings,
        accepts_locale: true,
        domains: [String::from("models.example.org")].into(), endpoints: Default::default(), reads_items: false, writable_dirs: Default::default() }
}

fn extend(args: &mut Vec<std::ffi::OsString>, items: &[&str]) { args.extend(items.iter().map(OsStr::new).map(OsStr::to_owned)); }

#[test]
fn mounted_runtime_uses_a_fixed_read_only_path_outside_the_project() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("repo");
    std::fs::create_dir(&root).unwrap();
    let path = tmp.path().join("renamed runtime");
    std::fs::write(&path, []).unwrap();
    for (electron, expected) in [(true, "/run/repograph-node/repograph-desktop"), (false, "/run/repograph-node/node")] {
        let mut cmd = Command::new("/usr/bin/bwrap");
        let node = NodeRuntime { path: path.clone(), electron };
        assert_eq!(mount_node(&mut cmd, node, &root).unwrap(), Path::new(expected));
        let args = cmd.as_std().get_args().collect::<Vec<_>>();
        assert_eq!(args[..3], [OsStr::new("--ro-bind"), path.canonicalize().unwrap().as_os_str(), OsStr::new(expected)]);
        assert_eq!(args.contains(&OsStr::new("ELECTRON_RUN_AS_NODE")), electron);
    }
    let internal = root.join("node");
    std::fs::write(&internal, []).unwrap();
    assert!(mount_node(&mut isolated(), NodeRuntime { path: internal, electron: false }, &root).is_err());
}

#[tokio::test]
async fn installed_linux_package_uses_exact_bwrap_and_broker_arguments() {
    let tmp = tempfile::tempdir().unwrap();
    let (root, package, settings, input) = (tmp.path().join("repo"), tmp.path().join("package"), tmp.path().join("settings"), tmp.path().join("images"));
    for path in [&root, &package, &settings, &input] { std::fs::create_dir(path).unwrap(); }
    let p = program(Some(package.clone()), package.join("bin/judge"), settings.clone());
    let broker = Broker::for_program(&p, Duration::from_secs(1)).unwrap().unwrap();
    let cmd = sandbox(&p, &Action::Classify { image: &input }, &root, Some(&broker), None).unwrap();
    let mut expected = Vec::new();
    extend(&mut expected, &["--die-with-parent", "--new-session", "--unshare-all", "--cap-drop", "ALL",
        "--clearenv", "--setenv", "HOME", "/home/plugin", "--setenv", "PATH", "/usr/bin", "--setenv", "LANG", "C.UTF-8",
        "--dir", "/home/plugin", "--dir", "/usr/bin", "--symlink", "usr/bin", "/bin"]);
    for path in ["/usr/lib", "/usr/lib64", "/usr/share", "/etc/ssl", "/etc/hosts", "/etc/resolv.conf", "/etc/nsswitch.conf", "/etc/ld.so.cache", "/etc/localtime"] {
        extend(&mut expected, &["--ro-bind-try", path, path]);
    }
    extend(&mut expected, &["--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64"]);
    for (name, dest) in [("env", "/usr/bin/env"), ("sh", "/usr/bin/sh"), ("bash", "/usr/bin/bash"), ("node", "/usr/bin/node"),
        ("python3", "/usr/bin/python3"), ("cat", "/usr/bin/cat"), ("sleep", "/usr/bin/sleep"), ("tee", "/usr/bin/tee")] {
        if let Some(path) = executable(name, &root) { expected.extend(["--ro-bind".into(), path.into_os_string(), dest.into()]); }
    }
    expected.extend(["--ro-bind".into(), settings.into_os_string(), "/home/plugin".into(), "--ro-bind".into(), package.into_os_string(), "/plugin".into()]);
    if Path::new("/usr/lib/git-core").is_dir() { extend(&mut expected, &["--tmpfs", "/usr/lib/git-core"]); }
    extend(&mut expected, &["--proc", "/proc", "--dev", "/dev", "--chdir", "/"]);
    expected.extend(["--ro-bind".into(), input.into_os_string(), "/input".into(), "--ro-bind".into(), broker.socket().into_os_string(),
        "/run/repograph-connect".into(), "--ro-bind".into(), std::env::current_exe().unwrap().into_os_string(), "/run/repograph-plugin-host".into()]);
    extend(&mut expected, &["--", "/run/repograph-plugin-host", "/plugin/bin/judge", "classify", "--image", "/input/thumbnail"]);
    assert_eq!(cmd.as_std().get_program(), "/usr/bin/bwrap");
    assert_eq!(cmd.as_std().get_args().collect::<Vec<_>>(), expected);
}

#[test]
fn registered_linux_tool_keeps_real_paths_and_original_bwrap_arguments() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("judge with spaces");
    let input = tmp.path().join("photo with spaces.png");
    let p = program(None, path.clone(), tmp.path().join("settings"));
    let cmd = sandbox(&p, &Action::Test(&input), tmp.path(), None, Some("en")).unwrap();
    let mut expected = Vec::new();
    extend(&mut expected, &["--die-with-parent", "--new-session", "--unshare-all", "--cap-drop", "ALL", "--share-net", "--ro-bind", "/", "/"]);
    if Path::new("/usr/bin/git").exists() { extend(&mut expected, &["--ro-bind", "/dev/null", "/usr/bin/git"]); }
    if Path::new("/usr/lib/git-core").is_dir() { extend(&mut expected, &["--tmpfs", "/usr/lib/git-core"]); }
    extend(&mut expected, &["--proc", "/proc", "--dev", "/dev", "--chdir", "/", "--"]);
    expected.extend([path.into_os_string(), "test".into(), "--image".into(), input.into_os_string()]);
    assert_eq!(cmd.as_std().get_program(), "/usr/bin/bwrap");
    assert_eq!(cmd.as_std().get_args().collect::<Vec<_>>(), expected);
}
