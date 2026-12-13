use super::{DeduplicateInput, deduplicate, list, restore};
use crate::{
    api::*, catalog::CatalogStore, config::Settings, index::Index, scan::ContentHash,
};
use std::{cell::Cell, fs};

const KEEP: &str = "lab/original.txt";
const COPY: &str = "lab/copy.txt";
const DATA: &[u8] = b"same bytes";

struct Fixture {
    dir: tempfile::TempDir,
    store: CatalogStore,
}
impl Fixture {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::write(root.join("repograph.toml"), "\
            [cleanup]\nsidecars=['{path}.uid']\n\
            [zones.lab]\npaths=['lab']\nrole='experiment'\n\
            [zones.live]\npaths=['live']\nrole='production'\n\
            [zones.tmp]\npaths=['tmp']\nrole='ephemeral'\n\
            [references]\nextensions=['md']\n").unwrap();
        let settings = Settings::load(root, None).unwrap();
        let store = CatalogStore::new(root, &settings.config.scan, None).unwrap();
        let f = Self { dir, store };
        f.write(KEEP, DATA);
        f.write(COPY, DATA);
        f
    }
    fn write(&self, path: &str, data: &[u8]) {
        let path = self.dir.path().join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, data).unwrap();
    }
    fn index(&self) -> Index {
        let root = self.dir.path();
        Index::build(root.into(), Settings::load(root, None).unwrap()).unwrap()
    }
    fn run(&self, i: &Index, paths: &[&str]) -> anyhow::Result<CleanupApplyResult> {
        deduplicate(i, &self.store, input(paths), |_| Ok(()))
    }
}
fn input(paths: &[&str]) -> DeduplicateInput {
    DeduplicateInput {
        keep: KEEP.into(), hash: ContentHash::of(DATA).to_string(),
        paths: paths.iter().map(|p| p.to_string()).collect(),
    }
}

#[test]
fn only_explicit_copies_move_and_restore_without_catalog_edits() {
    let f = Fixture::new();
    let root = f.dir.path();
    for p in ["lab/copy.png", "lab/other.txt", "lab/marked.png", "lab/unrelated.png"] {
        f.write(p, DATA);
    }
    f.store.update(None, |c| {
        for p in ["lab/marked.png", "lab/unrelated.png"] {
            c.assets.entry(p.into()).or_default().cleanup = Some(Cleanup::ToClean);
        }
        Ok(())
    }).unwrap();
    let before = fs::read(&f.store.path).unwrap();
    let index = f.index();
    let result = f.run(&index, &[KEEP, COPY, "lab/copy.png", "lab/marked.png"]).unwrap();
    assert_eq!(result.skipped.len(), 1);
    assert_eq!(result.skipped[0].path, "lab/marked.png");
    let batch = result.batch.unwrap();
    assert_eq!(batch.bytes, DATA.len() as u64 * 2);
    assert_eq!(list(root).unwrap().batches.len(), 1);
    for path in [KEEP, "lab/other.txt", "lab/marked.png", "lab/unrelated.png"] {
        assert_eq!(fs::read(root.join(path)).unwrap(), DATA);
    }
    for path in [COPY, "lab/copy.png"] { assert!(!root.join(path).exists()); }
    let restored = restore(root, &index.repo.settings, &f.store, RestoreInput { batch_id: batch.id, paths: None }).unwrap();
    assert_eq!(restored.restored, [COPY, "lab/copy.png"]);
    for path in restored.restored { assert_eq!(fs::read(root.join(path)).unwrap(), DATA); }
    assert_eq!(fs::read(&f.store.path).unwrap(), before);
}

#[test]
fn fresh_soft_folder_ephemeral_and_formal_references_and_protections_are_skipped() {
    let f = Fixture::new();
    let protected = ["lab/soft.txt", "folder/child.txt", "lab/temp.txt", "lab/formal.txt", "live/production.png",
        "lab/approved.png", "lab/pair.png", "lab/pair.png.uid", "tmp/noise.txt", "lab/catalog.md"];
    for path in protected { f.write(path, DATA); }
    let index = f.index();
    f.write("guide.md", b"[folder](folder/) [file](lab/formal.txt)");
    f.write("lab/note.md", b"[soft](soft.txt)");
    f.write("tmp/note.md", b"[temporary](../lab/temp.txt)");
    f.store.update(None, |c| {
        c.assets.entry("lab/approved.png".into()).or_default().status = EffectiveStatus::Status(AssetStatus::Approved);
        c.docs.insert("lab/catalog.md".into(), DocMeta::default());
        Ok(())
    }).unwrap();
    let result = f.run(&index, &protected).unwrap();
    assert!(result.batch.is_none());
    assert_eq!(result.skipped.len(), protected.len());
    for path in protected { assert!(f.dir.path().join(path).is_file(), "{path}"); }
}

#[test]
fn rejects_unsafe_requests_and_stale_or_marked_keepers() {
    let f = Fixture::new();
    let index = f.index();
    for path in [KEEP, "./lab/copy.txt", "../copy.txt", ".git/index", ".repograph/catalog.json", "lab/bad\npath"] {
        assert!(f.run(&index, &[path]).is_err(), "{path}");
    }
    assert!(f.run(&index, &[COPY, COPY]).is_err());
    let mut wrong = input(&[COPY]);
    wrong.hash = "0".repeat(64);
    assert!(deduplicate(&index, &f.store, wrong, |_| Ok(())).is_err());
    f.store.update(None, |c| {
        c.assets.entry(KEEP.into()).or_default().cleanup = Some(Cleanup::ToClean);
        Ok(())
    }).unwrap();
    assert!(f.run(&index, &[COPY]).is_err());
    f.store.update(None, |c| { c.assets.remove(KEEP); Ok(()) }).unwrap();
    f.write(KEEP, b"other data");
    assert!(f.run(&index, &[COPY]).is_err());
    fs::remove_file(f.dir.path().join(KEEP)).unwrap();
    assert!(f.run(&index, &[COPY]).is_err());
    assert_eq!(fs::read(f.dir.path().join(COPY)).unwrap(), DATA);
}

#[test]
fn a_replaced_copy_is_skipped_even_if_its_bytes_match() {
    let f = Fixture::new();
    let index = f.index();
    fs::rename(f.dir.path().join(COPY), f.dir.path().join("before.txt")).unwrap();
    f.write(COPY, DATA);
    let result = f.run(&index, &[COPY]).unwrap();
    assert!(result.batch.is_none());
    assert_eq!(result.skipped[0].reason, SkipReason::Changed);
}

#[test]
fn pending_extractors_and_stale_catalog_versions_leave_files_in_place() {
    let f = Fixture::new();
    let index = f.index();
    let result = deduplicate(&index, &f.store, input(&[COPY]), |_| {
        Err(crate::error::conflict(crate::tr!("repair.pending")))
    });
    assert!(result.is_err());
    f.store.update(None, |c| {
        c.assets.entry(COPY.into()).or_default().sha256 = Some(ContentHash::of(b"earlier"));
        Ok(())
    }).unwrap();
    let result = f.run(&index, &[COPY]).unwrap();
    assert_eq!(result.skipped[0].reason, SkipReason::Protected);
    assert_eq!(fs::read(f.dir.path().join(COPY)).unwrap(), DATA);
}

#[cfg(unix)]
#[test]
fn read_only_and_aliased_files_are_never_recycled() {
    let f = Fixture::new();
    let root = f.dir.path();
    let paths = [COPY, "lab/alias.txt", "lab/locked.txt", "lab/linked.txt"];
    std::os::unix::fs::symlink("copy.txt", root.join(paths[1])).unwrap();
    f.write(paths[2], DATA);
    let mut mode = fs::metadata(root.join(paths[2])).unwrap().permissions();
    mode.set_readonly(true);
    fs::set_permissions(root.join(paths[2]), mode).unwrap();
    fs::hard_link(root.join(KEEP), root.join(paths[3])).unwrap();
    let result = f.run(&f.index(), &paths).unwrap();
    assert!(result.batch.is_none());
    for path in paths { assert_eq!(fs::read(root.join(path)).unwrap(), DATA); }
}

#[test]
fn late_keeper_and_reference_races_roll_back_the_batch() {
    for edit in [KEEP, "guide.md"] {
        let f = Fixture::new();
        let index = f.index();
        let called = Cell::new(false);
        let result = deduplicate(&index, &f.store, input(&[COPY]), |_| {
            if called.replace(true) { f.write(edit, b"[new](lab/copy.txt)"); }
            Ok(())
        });
        assert!(result.is_err());
        assert_eq!(fs::read(f.dir.path().join(COPY)).unwrap(), DATA);
        assert!(list(f.dir.path()).unwrap().batches.is_empty());
    }
}
