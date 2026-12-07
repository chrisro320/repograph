use super::{Plan, convert};
use repograph_core::cleanup::{TxKind, TxOperation};
use std::{collections::BTreeMap, fs, os::unix::fs::symlink};

#[test]
fn plugins_reject_incomplete_or_escaping_plans() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let stage = root.join("stage");
    fs::create_dir(&stage).unwrap();
    fs::write(stage.join("real"), "staged").unwrap();
    fs::write(root.join("outside"), "private").unwrap();
    symlink("real", stage.join("link")).unwrap();
    symlink(root, stage.join("link-dir")).unwrap();
    let hash = "a".repeat(64);
    let targets = BTreeMap::from([("input.csv", Some(hash.clone()))]);
    for (file, sha) in [
        ("real".into(), Some(hash.clone())),
        (stage.join("real"), None),
        (root.join("outside"), Some(hash.clone())),
        (stage.join("../outside"), Some(hash.clone())),
        (stage.join("link"), Some(hash.clone())),
        (stage.join("link-dir/outside"), Some(hash.clone())),
    ] {
        let mut plan = Plan { summary: "檔案變更".into(), operations: vec![TxOperation { op: TxKind::Replace, target_path: "input.csv".into(), expected_from_sha: sha, staged_file: Some(file.to_str().unwrap().into()), sidecars: vec![], derived_from: None }] };
        let error = convert(&mut plan, &stage, &targets).unwrap_err();
        assert_eq!(super::super::exit_code(&error), 5);
    }
}
