use std::{fs, process::Command};
#[test]
fn boundary_check_exit_code_and_printed_source_match_the_report() {
    let root = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    for p in ["a", "b"] {
        fs::create_dir(root.path().join(p)).unwrap();
    }
    fs::write(
        root.path().join("a/one.md"),
        "
[item](../b/file.bin)",
    )
    .unwrap();
    fs::write(root.path().join("b/file.bin"), "").unwrap();
    let run = || {
        Command::new(env!("CARGO_BIN_EXE_repograph"))
            .env("REPOGRAPH_LANG", "zh-TW")
            .env_remove("LC_ALL").env_remove("LC_MESSAGES").env_remove("LANG")
            .env("HOME", home.path())
            .env("XDG_DATA_HOME", home.path())
            .env("XDG_CONFIG_HOME", home.path())
            .current_dir(root.path())
            .args(["modules", "--check"])
            .output()
            .unwrap()
    };
    fs::write(
        root.path().join("repograph.toml"),
        "[kinds]
md='code'
[[modules.rules]]
id='boundary'
label='rule'
from=['a']
to=['b']
",
    )
    .unwrap();
    let out = run();
    assert_eq!(out.status.code(), Some(1), "{}", String::from_utf8_lossy(&out.stderr));
    assert!(String::from_utf8(out.stdout).unwrap().contains("a/one.md:2 → b/file.bin (boundary)"));
    fs::write(root.path().join("a/one.md"), "").unwrap();
    assert!(run().status.success());
}

#[cfg(target_os = "linux")]
#[test]
fn coverage_tracks_installed_disabled_and_enabled_reference_extractors() {
    use repograph_core::plugins::Registry;
    use serde_json::Value;
    use std::path::PathBuf;
    let case = "REPOGRAPH_COVERAGE_FIXTURE";
    let Ok(home) = std::env::var(case) else {
        let home = tempfile::tempdir().unwrap();
        assert!(
            Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "coverage_tracks_installed_disabled_and_enabled_reference_extractors"])
                .env(case, home.path())
                .env("HOME", home.path())
                .env("XDG_CONFIG_HOME", home.path().join("config"))
                .env("XDG_DATA_HOME", home.path().join("data"))
                .env("XDG_CACHE_HOME", home.path().join("cache"))
                .status()
                .unwrap()
                .success()
        );
        return;
    };
    let home = PathBuf::from(home);
    let repo = home.join("repo");
    fs::create_dir(&repo).unwrap();
    fs::write(repo.join("repograph.toml"), "[kinds]\ncsv='code'\n").unwrap();
    fs::write(repo.join("table.CSV"), "").unwrap();
    let bundles = home.join("bundles");
    let package = bundles.join("plugin");
    fs::create_dir_all(&package).unwrap();
    fs::write(
        package.join("plugin.toml"),
        include_str!("../../../docs/architecture/reference-plugins/ref-inspector-py/plugin.toml"),
    )
    .unwrap();
    use std::os::unix::fs::PermissionsExt;
    let worker = package.join("worker.py");
    fs::write(
        &worker,
        include_bytes!("../../../docs/architecture/reference-plugins/ref-inspector-py/worker.py"),
    )
    .unwrap();
    fs::set_permissions(worker, fs::Permissions::from_mode(0o700)).unwrap();
    let coverage = || {
        let out = Command::new(env!("CARGO_BIN_EXE_repograph"))
            .env("REPOGRAPH_LANG", "zh-TW")
            .env_remove("LC_ALL").env_remove("LC_MESSAGES").env_remove("LANG")
            .current_dir(&repo)
            .env("REPOGRAPH_BUNDLED_EXTENSIONS", &bundles)
            .args(["modules", "--json"])
            .output()
            .unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        serde_json::from_slice::<Value>(&out.stdout).unwrap()["coverage"].clone()
    };
    let suggested = coverage();
    assert_eq!(suggested["code_files"], 1);
    assert_eq!(suggested["suggest"]["installed"], false);
    let registry = Registry::for_project(&repo).unwrap();
    let id = registry.install(&package).unwrap();
    let disabled = coverage();
    assert_eq!(disabled["covered"], 0);
    assert_eq!(disabled["suggest"]["installed"], true);
    let revision = registry.list(&[]).unwrap().0.into_iter().find(|p| p.id == id).unwrap().revision;
    registry.enable(&id, true, &revision).unwrap();
    let enabled = coverage();
    assert_eq!(enabled["covered"], 1);
    assert!(enabled["suggest"].is_null());
}
