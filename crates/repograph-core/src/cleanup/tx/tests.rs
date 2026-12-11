use std::fs;
use super::*;
use sha2::{Digest, Sha256};
use std::{cell::Cell, collections::BTreeMap, panic::{AssertUnwindSafe, catch_unwind}};
use tempfile::TempDir;

thread_local! { static FAULT: Cell<Option<(&'static str, usize)>> = const { Cell::new(None) }; }

pub(super) fn checkpoint(step: &str) {
    FAULT.with(|fault| {
        if let Some((stage, occurrence)) = fault.get() && stage == step {
            if occurrence == 1 { fault.set(None); panic!("中斷 {step}"); }
            fault.set(Some((stage, occurrence - 1)));
        }
    });
}

fn interrupt(step: &'static str, occurrence: usize, action: impl FnOnce() -> Result<()>) {
    FAULT.set(Some((step, occurrence)));
    let result = catch_unwind(AssertUnwindSafe(action));
    assert!(FAULT.replace(None).is_none() && result.is_err(), "未在 {step}/{occurrence} 中斷：{result:?}");
}

fn snapshot(root: &Path) -> BTreeMap<String, Option<Vec<u8>>> {
    fn walk(dir: &Path, base: &Path, out: &mut BTreeMap<String, Option<Vec<u8>>>) {
        for entry in fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            let key = crate::paths::repo_key(path.strip_prefix(base).unwrap()).unwrap();
            if key == ".repograph" { continue; }
            if path.is_dir() { out.insert(key, None); walk(&path, base, out); }
            else { out.insert(key, Some(fs::read(&path).unwrap())); }
        }
    }
    let mut out = BTreeMap::new();
    walk(root, root, &mut out);
    out
}

struct Fixture { root: TempDir, stage: TempDir, settings: Settings, ops: Vec<TxOperation> }

impl Fixture {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let stage = tempfile::tempdir().unwrap();
        let mut settings = Settings::inferred(root.path()).unwrap();
        settings.config.cleanup.sidecars = vec!["{path}.aux".into(), "{stem}.meta".into()];
        fs::create_dir(root.path().join("items")).unwrap();
        for (p,b) in [("a", "old"), ("a.aux", "kept"), ("items/b.bin", "deleted"), ("items/b.meta", "paired")] { fs::write(root.path().join(p), b).unwrap(); }
        fs::write(stage.path().join("data"), [0, 220, 255]).unwrap();
        let op = |op, path: &str, old: Option<&str>, staged: Option<&str>| TxOperation {
            op, target_path: path.into(), expected_from_sha: old.map(|b| hex::encode(Sha256::digest(b))), staged_file: staged.map(str::to_owned), sidecars: vec![], derived_from: None,
        };
        Self { root, stage, settings, ops: vec![op(TxKind::Replace, "a", Some("old"), Some("data")), op(TxKind::Create, "new/folder/c", None, Some("data")), op(TxKind::DeleteToTrash, "items/b.bin", Some("deleted"), None)] }
    }
    fn engine(&self) -> TxEngine<'_> { TxEngine::new(self.root.path(), false) }
    fn commit(&self) -> Result<String> { self.engine().commit(self.stage.path(), &self.ops, &self.settings, "測試動作") }
    fn batch(&self) -> std::path::PathBuf {
        fs::read_dir(self.root.path().join(".repograph/tx")).unwrap().map(Result::unwrap)
            .find(|entry| entry.file_name().to_str().is_some_and(wal::valid_id)).unwrap().path()
    }
    fn journal(&self) -> serde_json::Value {
        let path = self.batch();
        serde_json::from_slice(&fs::read(path.join("journal.json")).unwrap()).unwrap()
    }
}

#[test]
fn pending_commit_recovers_at_each_publication_boundary() {
    for (step, count) in [("locked", 1), ("backup", 4), ("prepared", 1), ("pending", 1), ("copying", 2), ("detached", 2), ("applying", 4)] {
        for i in 1..=count {
            let f = Fixture::new();
            let before = snapshot(f.root.path());
            interrupt(step, i, || f.commit().map(drop));
            f.engine().recover().unwrap();
            f.engine().recover().unwrap();
            assert_eq!(snapshot(f.root.path()), before, "{step}/{i}");
            if matches!(step, "pending" | "copying" | "applying") { assert_eq!(f.journal()["state"], "aborted"); }
        }
    }
}

#[test]
fn durable_commit_survives_restart_and_interrupted_undo_finishes() {
    for (step, count) in [("undoing",1), ("restoring",4), ("copying",3), ("detached",1)] {
        for i in 1..=count {
            let f = Fixture::new();
            let before = snapshot(f.root.path());
            interrupt("applied", 1, || f.commit().map(drop));
            f.engine().recover().unwrap();
            let batch = f.batch();
            let id = batch.file_name().unwrap().to_str().unwrap();
            assert_eq!(fs::read(f.root.path().join("a")).unwrap(), [0,220,255]);
            assert_eq!(fs::read(f.root.path().join("a.aux")).unwrap(), b"kept");
            assert_eq!(fs::read(f.root.path().join("new/folder/c")).unwrap(), [0,220,255]);
            assert!(!f.root.path().join("items/b.meta").exists());
            assert!(!f.root.path().join("items/b.bin").exists());
            interrupt(step, i, || f.engine().undo(id));
            f.engine().recover().unwrap();
            f.engine().recover().unwrap();
            assert_eq!(f.journal()["state"], "restored");
            assert_eq!(snapshot(f.root.path()), before);
        }
    }
}

#[test]
fn any_conflict_refuses_the_entire_commit_or_undo() {
    let f = Fixture::new();
    for (path, data) in [("new/folder/c", "occupied"), ("items/b.bin", "newer")] {
        let p = f.root.path().join(path);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(&p, data).unwrap();
        let before = snapshot(f.root.path());
        assert!(f.commit().unwrap_err().to_string().contains("已變更"));
        assert_eq!(snapshot(f.root.path()), before);
        fs::remove_file(p).unwrap();
    }
    fs::write(f.root.path().join("items/b.bin"), "deleted").unwrap();
    let id = f.commit().unwrap();
    for (path, data) in [("new/folder/c", "edited"), ("items/b.meta", "recreated"), ("a.aux", "edited sidecar")] {
        let p = f.root.path().join(path);
        let original = fs::read(&p).ok();
        fs::write(&p, data).unwrap();
        let before = snapshot(f.root.path());
        assert!(f.engine().undo(&id).unwrap_err().to_string().contains("已變更"));
        assert_eq!(snapshot(f.root.path()), before);
        assert_eq!(f.journal()["state"], "applied");
        if let Some(b) = original { fs::write(p,b).unwrap(); } else { fs::remove_file(p).unwrap(); }
    }
    f.engine().undo(&id).unwrap();
}

#[test]
fn read_only_and_contended_engines_leave_data_untouched() {
    let f = Fixture::new();
    let readonly = TxEngine::new(f.root.path(), true);
    assert!(readonly.commit(f.stage.path(), &f.ops, &f.settings, "測試動作").is_err());
    readonly.recover().unwrap();
    assert!(!f.root.path().join(".repograph").exists());
    let before = snapshot(f.root.path());
    let (_guard, _) = lock(&directory(f.root.path()).unwrap()).unwrap();
    assert!(f.commit().unwrap_err().to_string().contains("另一個交易"));
    assert_eq!(snapshot(f.root.path()), before);
    drop(_guard);
    let id = f.commit().unwrap();
    let after = snapshot(f.root.path());
    assert!(readonly.undo(&id).unwrap_err().to_string().contains("唯讀"));
    assert_eq!(snapshot(f.root.path()), after);
    interrupt("undoing", 1, || f.engine().undo(&id));
    assert!(readonly.recover().is_err());
    assert_eq!(snapshot(f.root.path()), after);
    f.engine().recover().unwrap();
    assert_eq!(snapshot(f.root.path()), before);
}

#[cfg(unix)]
#[test]
fn paths_and_links_cannot_escape_either_root() {
    use std::os::unix::fs::symlink;
    let mut f = Fixture::new();
    for dir in [&f.root, &f.stage] {
        symlink(f.stage.path().join("data"), dir.path().join("leaf")).unwrap();
        symlink(f.stage.path(), dir.path().join("alias")).unwrap();
    }
    for path in ["/absolute", "../escape", "else/../a", "foo\\bar", "a\nb", ".git/config", ".repograph/tx.lock", "leaf", "alias/data"] {
        f.ops[0].target_path = path.into();
        assert!(f.commit().is_err(), "target {path}");
        f.ops[0].target_path = "a".into();
        f.ops[0].staged_file = Some(path.into());
        assert!(f.commit().is_err(), "stage {path}");
        f.ops[0].staged_file = Some("data".into());
    }
    let outside = f.stage.path().join("data");
    fs::remove_file(f.root.path().join("items/b.meta")).unwrap();
    symlink(&outside, f.root.path().join("items/b.meta")).unwrap();
    assert!(f.commit().is_err());
    assert_eq!(fs::read(outside).unwrap(), [0,220,255]);
    assert_eq!(fs::read(f.root.path().join("a")).unwrap(), b"old");
}

#[test]
fn explicitly_staged_sidecar_and_primary_share_one_undo_guard() {
    let mut f = Fixture::new();
    let before = snapshot(f.root.path());
    let mut side = f.ops[0].clone();
    side.target_path = "a.aux".into();
    side.expected_from_sha = Some(hex::encode(Sha256::digest(b"kept")));
    f.ops[0].sidecars.push(side.target_path.clone());
    f.ops.push(side);
    let id = f.commit().unwrap();
    let path = f.root.path().join("a.aux");
    assert_eq!(fs::read(&path).unwrap(), [0, 220, 255]);
    let scratch = f.root.path().join(wal::temp_name(&id, 0));
    fs::write(&scratch, b"external").unwrap();
    assert!(f.engine().undo(&id).is_err());
    assert_eq!(fs::read(&scratch).unwrap(), b"external");
    assert_eq!(fs::read(&path).unwrap(), [0, 220, 255]);
    fs::remove_file(scratch).unwrap();
    f.engine().undo(&id).unwrap();
    assert_eq!(snapshot(f.root.path()), before);
}

#[test]
fn long_repo_keys_commit_and_undo_without_truncation() {
    let mut f = Fixture::new();
    let name = "x".repeat(90);
    let path = format!("{name}/{name}/{name}/new.bin");
    f.ops.retain(|op| op.op == TxKind::Create);
    f.ops[0].target_path = path.clone();
    let id = f.commit().unwrap();
    assert_eq!(fs::read(f.root.path().join(&path)).unwrap(), [0, 220, 255]);
    f.engine().undo(&id).unwrap();
    assert!(!f.root.path().join(path).exists());
}

#[cfg(any(windows, target_os = "macos"))]
#[test]
fn case_aliases_cannot_publish_two_operations_to_one_destination() {
    let mut f = Fixture::new();
    f.ops.retain(|op| op.op == TxKind::Create);
    let mut alias = f.ops[0].clone();
    alias.target_path.make_ascii_uppercase();
    f.ops.push(alias);
    assert!(f.engine().preview(f.stage.path(), &f.ops, &f.settings).is_err());
    assert!(!f.root.path().join(".repograph").exists());
}

#[test]
fn readonly_preview_reads_real_bytes_without_creating_transaction_metadata() {
    let f = Fixture::new();
    let engine = TxEngine::new(f.root.path(), true);
    assert_eq!(engine.fingerprint("a", &f.settings).unwrap(), hex::encode(Sha256::digest(b"old")));
    assert!(engine.fingerprint("../a", &f.settings).is_err());
    let before = snapshot(f.root.path());
    engine.preview(f.stage.path(), &f.ops, &f.settings).unwrap();
    assert_eq!(snapshot(f.root.path()), before);
    fs::write(f.root.path().join("a"), "revised").unwrap();
    assert!(engine.preview(f.stage.path(), &f.ops, &f.settings).is_err());
    assert_eq!(fs::read(f.root.path().join("a")).unwrap(), b"revised");
    assert!(!f.root.path().join(".repograph").exists());
}

#[test]
fn last_change_names_the_batch_only_while_the_file_still_holds_its_result() {
    let f = Fixture::new();
    let engine = f.engine();
    assert!(engine.last_change("a").unwrap().is_none());
    let id = f.commit().unwrap();
    let batch = engine.last_change("a").unwrap().unwrap();
    assert_eq!((batch.id.as_str(), batch.label.as_str(), batch.files), (id.as_str(), "測試動作", 4));
    assert!(engine.last_change("a.aux").unwrap().is_none());
    fs::write(f.root.path().join("a"), "edited later").unwrap();
    assert!(engine.last_change("a").unwrap().is_none());
    fs::write(f.root.path().join("a"), [0, 220, 255]).unwrap();
    engine.undo(&id).unwrap();
    assert!(engine.last_change("a").unwrap().is_none());
}
