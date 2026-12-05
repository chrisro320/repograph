use super::{PreviewerDescription, Scene, TrialFiles, cache_directory};
use std::{fs, os::unix::fs::symlink, path::Path};
use tempfile::tempdir;

fn description() -> PreviewerDescription {
    serde_json::from_value(serde_json::json!({
        "protocol": 1, "label": "場景工具", "root_marker": "app.marker",
        "scene_extensions": ["scene"], "target_extensions": ["img"],
        "keep": ["aux/cache"], "requirements": [], "width": 1, "height": 1,
    })).unwrap()
}

fn write(root: &Path, path: &str, value: &str) {
    let path = root.join(path);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, value).unwrap();
}

#[test]
fn preview_workspace_sync_preserves_only_the_saved_cache() {
    let base = tempdir().unwrap();
    let repo = base.path().join("repo");
    let original = repo.join("nested");
    for (name, value) in [
        ("app.marker", "marker"), ("test.scene", "scene"), ("art/old.img", "old"),
        ("art/edit.img", "short"), ("aux/cache/entry", "seed"), ("aux/deleted", "stale"),
        (".git/config", "git"), (".repograph/swaps/hidden", "internal"),
    ] {
        write(&original, name, value);
    }
    write(base.path(), "outside.img", "outside");
    symlink(base.path().join("outside.img"), original.join("art/escaped.img")).unwrap();
    symlink(original.join("art/edit.img"), original.join("alias.img")).unwrap();
    write(&repo, "app.marker", "outer marker");
    let desc = description();
    let scene = Scene::locate(&repo, "nested/test.scene", &desc).unwrap();
    assert_eq!(scene.root, "nested");
    let cache = cache_directory(&repo, &base.path().join("cache")).unwrap();
    let workspace = scene.sync(&repo, &cache, "example", &desc.keep).unwrap();
    assert_eq!(workspace.file_name().unwrap().to_str().unwrap(), "233562de");
    assert_eq!(fs::read(workspace.join("alias.img")).unwrap(), b"short");
    assert_eq!(fs::read(workspace.join("aux/cache/entry")).unwrap(), b"seed");
    for excluded in ["art/escaped.img", ".git", ".repograph"] {
        assert!(fs::symlink_metadata(workspace.join(excluded)).is_err());
    }
    write(&original, "art/edit.img", "a longer asset");
    fs::remove_file(original.join("art/old.img")).unwrap();
    fs::remove_dir_all(original.join("aux")).unwrap();
    write(&workspace, "aux/cache/entry", "generated");
    write(&workspace, "injected", "temporary");
    assert_eq!(scene.sync(&repo, &cache, "example", &desc.keep).unwrap(), workspace);
    assert_eq!(fs::read(workspace.join("alias.img")).unwrap(), b"a longer asset");
    assert_eq!(fs::read(workspace.join("aux/cache/entry")).unwrap(), b"generated");
    for deleted in ["art/old.img", "aux/deleted", "injected"] {
        assert!(!workspace.join(deleted).exists());
    }
}

#[test]
fn preview_uses_the_real_target_baseline_and_frozen_candidate() {
    let base = tempdir().unwrap();
    let repo = base.path().join("repo");
    for (name, value) in [
        ("app.marker", "marker"), ("test.scene", "scene"),
        ("art/target.img", "first original"), ("art/candidate.IMG", "candidate"),
    ] {
        write(&repo, name, value);
    }
    symlink("art/target.img", repo.join("alias.img")).unwrap();
    let desc = description();
    let scene = Scene::locate(&repo, "test.scene", &desc).unwrap();
    let cache = cache_directory(&repo, &base.path().join("cache")).unwrap();
    let mut files = TrialFiles::open(repo.clone(), &cache, "fixture", &scene, &desc).unwrap();
    write(&repo, "art/target.img", "edited baseline");
    let trial = files.trial("alias.img", "art/candidate.IMG", &desc.target_extensions).unwrap();
    assert_eq!(trial.changed, Path::new("art/target.img"));
    assert_eq!(trial.original_sha256, {
        use sha2::{Digest, Sha256};
        hex::encode(Sha256::digest(b"edited baseline"))
    });
    assert_eq!(fs::read(files.workspace.join("alias.img")).unwrap(), b"candidate");
    write(&repo, "art/candidate.IMG", "new candidate");
    files.select(None).unwrap();
    assert_eq!(fs::read(files.workspace.join("alias.img")).unwrap(), b"edited baseline");
    files.select(Some(&trial.candidate_sha256)).unwrap();
    assert_eq!(fs::read(files.workspace.join("alias.img")).unwrap(), b"candidate");
    let workspace = files.workspace.clone();
    let frames = files.frames();
    drop(files);
    assert_eq!(fs::read(workspace.join("alias.img")).unwrap(), b"edited baseline");
    assert_eq!(fs::read(repo.join("art/target.img")).unwrap(), b"edited baseline");
    assert!(!frames.exists());
}

#[test]
fn preview_swap_backups_are_excluded_from_scans() {
    let repo = tempdir().unwrap();
    write(repo.path(), ".repograph/swaps/record/original", "backup");
    write(repo.path(), ".repograph/swap-notes.txt", "notes");
    let settings = crate::config::Settings::load(repo.path(), None).unwrap();
    let inventory = crate::scan::Repo::scan(repo.path().into(), settings).unwrap();
    assert!(!inventory.dirs.contains_key(".repograph/swaps"));
    assert!(inventory.files.iter().any(|file| &*file.path == ".repograph/swap-notes.txt"));
}
