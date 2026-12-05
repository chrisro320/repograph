use super::{
    list_swaps,
    swaps::{Apply, ApplyPoint, PreviewSwap, PreviewSwapState, apply_with},
};
use anyhow::anyhow;
use sha2::{Digest, Sha256};
use std::{fs::{self, File}, path::{Path, PathBuf}};
use tempfile::{TempDir, tempdir};

struct Fixture {
    dir: TempDir,
}

impl Fixture {
    fn new() -> Self {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join("target.img"), b"original").unwrap();
        fs::write(dir.path().join("candidate.img"), b"candidate").unwrap();
        Self { dir }
    }

    fn root(&self) -> &Path { self.dir.path() }

    fn swaps(&self) -> PathBuf { self.root().join(".repograph/swaps") }

    fn interrupt(&self, point: ApplyPoint) -> anyhow::Error {
        let root = self.root();
        let input = Apply {
            target: "target.img", from_sha: &hex::encode(Sha256::digest(b"original")),
            to_sha: &hex::encode(Sha256::digest(b"candidate")), candidate: "candidate.img",
            scene: "main.scene", snapshot: File::open(root.join("candidate.img")).unwrap(),
        };
        apply_with(root, &root.join(".repograph/catalog.json"), input, |stage| {
            if stage == point { Err(anyhow!("模擬寫入中斷")) } else { Ok(()) }
        }).and_then(|commit| commit.finish()).unwrap_err()
    }

    fn manifest(&self) -> PathBuf {
        fs::read_dir(self.swaps()).unwrap().map(Result::unwrap)
            .find(|entry| entry.file_type().unwrap().is_dir()).unwrap().path().join("manifest.json")
    }
}

#[test]
fn preview_backup_failure_cannot_change_target_or_leave_partial_manifest() {
    let f = Fixture::new();
    assert!(f.interrupt(ApplyPoint::Backup).to_string().contains("尚未套用"));
    assert_eq!(fs::read(f.root().join("target.img")).unwrap(), b"original");
    assert!(list_swaps(f.root(), None, false).unwrap().swaps.is_empty());
    assert!(!f.root().join(".repograph/swap-log.jsonl").exists());
}

#[test]
fn preview_interrupted_swap_reconciles_from_disk() {
    for (point, external, expected, undoable) in [
        (ApplyPoint::BeforeReplace, false, PreviewSwapState::Aborted, false),
        (ApplyPoint::BeforeReplace, true, PreviewSwapState::Unknown, false),
        (ApplyPoint::AfterReplace, false, PreviewSwapState::Applied, true),
    ] {
        let f = Fixture::new();
        let after_replace = point == ApplyPoint::AfterReplace;
        let _ = f.interrupt(point);
        let manifest = f.manifest();
        let bytes = fs::read(&manifest).unwrap();
        let pending: PreviewSwap = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(pending.state, PreviewSwapState::Pending);
        assert_eq!(fs::read(manifest.with_file_name("original")).unwrap(), b"original");
        assert_eq!(fs::read(f.root().join("target.img")).unwrap(), if after_replace { b"candidate".as_slice() } else { b"original" });
        if external { fs::write(f.root().join("target.img"), b"external").unwrap(); }
        let view = list_swaps(f.root(), Some("target.img"), true).unwrap();
        assert_eq!(view.swaps[0].state, expected);
        assert!(!view.swaps[0].undoable);
        assert_eq!(fs::read(&manifest).unwrap(), bytes);
        let written = list_swaps(f.root(), None, false).unwrap();
        assert_eq!(written.swaps[0].state, expected);
        assert_eq!(written.swaps[0].undoable, undoable);
        let resolved: PreviewSwap = serde_json::from_slice(&fs::read(&manifest).unwrap()).unwrap();
        assert_eq!(resolved.state, expected);
    }
}

#[test]
fn preview_swap_listing_filters_and_caps_newest_first() {
    let f = Fixture::new();
    fs::create_dir_all(f.swaps()).unwrap();
    for n in 0..24 {
        let id = format!("{n:032x}");
        let dir = f.swaps().join(&id);
        fs::create_dir(&dir).unwrap();
        let target = if n == 23 { "another.img" } else { "target.img" };
        fs::write(dir.join("manifest.json"), serde_json::to_vec(&serde_json::json!({
            "id": id, "ts": format!("2026-01-01T00:00:{n:02}Z"), "target": target,
            "candidate": "candidate.img", "scene": "main.scene", "from_sha": "unused",
            "to_sha": "unused", "state": "restored", "undoable": false,
        })).unwrap()).unwrap();
    }
    let listed = list_swaps(f.root(), Some("target.img"), false).unwrap().swaps;
    assert_eq!(listed.iter().map(|swap| swap.ts.as_str()).collect::<Vec<_>>(),
        (3..23).rev().map(|n| format!("2026-01-01T00:00:{n:02}Z")).collect::<Vec<_>>());
}
