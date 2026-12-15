#[path = "cleanup/risk.rs"]
mod risk;
#[path = "cleanup/strength.rs"]
mod strength;

use repograph_core::{
    api::*, catalog::CatalogStore, cleanup, config::Settings, refs::index::RefIndex, scan::Repo,
};
use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};
const CONFIG: &str = "use=['visual-assets']\n[cleanup]\nsidecars=['{path}.import','{path}.uid']\n[zones.lab]\npaths=['lab']\nrole='experiment'\n[zones.tasks]\npaths=['.tasks']\nrole='ephemeral'\n[references]\nextensions=['md','json','jsonl']\n";
struct Fixture {
    root: tempfile::TempDir,
    catalog: Option<PathBuf>,
    external: tempfile::TempDir,
}
impl Fixture {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join("repograph.toml"), CONFIG).unwrap();
        fs::create_dir(root.path().join("lab")).unwrap();
        let external = tempfile::tempdir().unwrap();
        let catalog = Some(external.path().join("catalog.json"));
        Self {
            root,
            catalog,
            external,
        }
    }
    fn root(&self) -> &Path {
        self.root.path()
    }
    fn cfg(&self) -> Settings {
        Settings::load(self.root(), None)
            .unwrap()
            .with_catalog(self.root(), self.catalog.as_deref())
            .unwrap()
    }
    fn store(&self) -> CatalogStore {
        CatalogStore::new(
            self.root(),
            &self.cfg().config.scan,
            self.catalog.as_deref(),
        )
        .unwrap()
    }
    fn asset(&self, p: &str, b: &str) {
        let path = self.root().join(p);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, b).unwrap()
    }
    fn basket(&self, paths: &[&str]) {
        self.store()
            .update(None, |c| {
                for p in paths {
                    c.assets.entry(p.to_string()).or_default().cleanup = Some(Cleanup::ToClean)
                }
                Ok(())
            })
            .unwrap();
    }
    fn index(&self) -> (Repo, RefIndex) {
        let repo = Repo::scan(self.root().into(), self.cfg()).unwrap();
        let refs = RefIndex::scan(&repo).unwrap();
        (repo, refs)
    }
    fn plan(&self) -> CleanupPlan {
        let (r, refs) = self.index();
        cleanup::plan(&r, &refs, &self.store().read().unwrap().1).unwrap()
    }
    fn apply(&self, input: CleanupApplyInput) -> anyhow::Result<CleanupApplyResult> {
        cleanup::apply(self.root(), self.cfg(), &self.store(), input)
    }
    fn restore(&self, id: &str, paths: Option<Vec<String>>) -> anyhow::Result<RestoreResult> {
        cleanup::restore(
            self.root(),
            &self.cfg(),
            &self.store(),
            RestoreInput {
                batch_id: id.into(),
                paths,
            },
        )
    }
    fn purge(&self, id: &str, confirm: &str) -> anyhow::Result<String> {
        cleanup::purge(
            self.root(),
            &self.store(),
            PurgeInput {
                batch_id: id.into(),
                confirm: confirm.into(),
            },
        )
    }
    fn git(&self, args: &[&str]) -> String {
        let r = Command::new("git")
            .arg("-C")
            .arg(self.root())
            .args([
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@invalid",
                "-c",
                "commit.gpgsign=false",
            ])
            .args(args)
            .output()
            .unwrap();
        assert!(r.status.success(), "{}", String::from_utf8_lossy(&r.stderr));
        String::from_utf8(r.stdout).unwrap()
    }
}
fn confirm(plan: CleanupPlan) -> CleanupApplyInput {
    CleanupApplyInput {
        items: plan
            .items
            .into_iter()
            .map(|i| ConfirmedItem {
                path: i.path,
                sha256: i.sha256,
                ..ConfirmedItem::default()
            })
            .collect(),
        reason: "人工確認".into(),
    }
}
#[test]
fn restored_set_member_keeps_its_cover_role_and_basket_despite_an_identical_copy() {
    use repograph_core::{hygiene::HygieneView, index::Index, sets};
    let f = Fixture::new();
    let cover = "lab/cover.png";
    let other = "lab/side.png";
    let copy = "lab/copy.png";
    f.asset(cover, "cover");
    f.asset(other, "other");
    let (repo, _) = f.index();
    let store = f.store();
    let (_, id) = store
        .patch(None, |c| {
            sets::create(
                &repo,
                c,
                &SetCreateInput {
                    title: "風車".into(),
                    paths: vec![other.into(), cover.into()],
                    category: None,
                },
            )
        })
        .unwrap();
    let cover_and_role = serde_json::from_value(serde_json::json!({
        "cover": cover, "roles": {(cover): "concept"}
    }))
    .unwrap();
    store
        .patch(None, |c| sets::patch(&repo, c, &id, &cover_and_role))
        .unwrap();
    f.basket(&[cover]);
    let plan = f.plan();
    assert_eq!(plan.protected, 0);
    let batch = f.apply(confirm(plan)).unwrap().batch.unwrap();
    f.asset(copy, "cover");
    let h = HygieneView::default();
    let scan = || Index::build(f.root().into(), f.cfg()).unwrap();
    let absent = scan();
    assert_eq!(store.reconcile(&absent, None).unwrap(), 0);
    let (rev, cat) = store.read().unwrap();
    let set = sets::detail(&absent, &h, &cat, &rev, &id).unwrap();
    assert_eq!(set.missing, [cover]);
    assert_eq!(set.items.len(), 1);
    assert_eq!(set.cover_path, other);
    assert!(!cat.assets.contains_key(copy));
    f.basket(&[other]);
    let last = f.apply(confirm(f.plan())).unwrap().batch.unwrap();
    let empty = scan();
    assert_eq!(store.reconcile(&empty, None).unwrap(), 0);
    let (rev, cat) = store.read().unwrap();
    let set = sets::detail(&empty, &h, &cat, &rev, &id).unwrap();
    assert_eq!(set.missing, [other, cover]);
    assert!(set.items.is_empty());
    assert_eq!(set.cover_path, cover);
    assert_eq!(f.restore(&last.id, None).unwrap().restored, [other]);
    assert_eq!(f.restore(&batch.id, None).unwrap().restored, [cover]);
    let returned = scan();
    store.reconcile(&returned, Some(&absent.repo)).unwrap();
    let (rev, cat) = store.read().unwrap();
    let set = sets::detail(&returned, &h, &cat, &rev, &id).unwrap();
    assert!(set.missing.is_empty());
    assert_eq!(set.items.len(), 2);
    assert_eq!(set.cover_path, cover);
    assert_eq!(set.items[1].role, "concept");
    assert_eq!(cat.assets[cover].cleanup, Some(Cleanup::ToClean));
}

#[test]
fn cleanup_discard_deduplicates_shared_and_explicitly_selected_sidecars() {
    for include_sidecar in [false, true] {
        for reverse in [false, true] {
            let f = Fixture::new();
            fs::write(f.root().join("repograph.toml"), "[cleanup]\nsidecars=['{stem}.jpg']\n").unwrap();
            for path in ["lab/a.png", "lab/a.webp", "lab/a.jpg"] {
                f.asset(path, path);
            }
            let mut paths = vec!["lab/a.png".to_owned(), "lab/a.webp".to_owned()];
            if include_sidecar {
                paths.push("lab/a.jpg".into());
            }
            if reverse {
                paths.reverse();
            }
            let discarded = cleanup::discard(
                f.root(),
                f.cfg(),
                &f.store(),
                DiscardInput { paths: paths.clone(), reason: None },
            ).unwrap();
            assert!(discarded.skipped.is_empty());
            let batch = discarded.batch.unwrap();
            assert_eq!(batch.items.len(), paths.len());
            assert_eq!(batch.bytes, ["lab/a.png", "lab/a.webp", "lab/a.jpg"].iter().map(|p| p.len() as u64).sum::<u64>());
            assert_eq!(
                batch.items.iter().flat_map(|item| item.sidecars.iter()).filter(|path| path.as_str() == "lab/a.jpg").count(),
                usize::from(!include_sidecar),
            );
            for path in ["lab/a.png", "lab/a.webp", "lab/a.jpg"] {
                assert!(!f.root().join(path).exists(), "{path}");
            }
            let restored = f.restore(&batch.id, None).unwrap();
            assert!(restored.skipped.is_empty());
            for path in ["lab/a.png", "lab/a.webp", "lab/a.jpg"] {
                assert_eq!(fs::read_to_string(f.root().join(path)).unwrap(), path);
            }
        }
    }
}

#[test]
fn apply_rescans_and_skips_changed_protected_missing_and_not_in_basket() {
    let f = Fixture::new();
    let paths = ["lab/a.png", "lab/b.png", "lab/c.png", "lab/d.png"];
    for p in paths {
        f.asset(p, p)
    }
    f.basket(&paths);
    let input = confirm(f.plan());
    f.asset(paths[0], "different");
    f.asset("new.md", "![new exact](lab/b.png)");
    fs::remove_file(f.root().join(paths[2])).unwrap();
    f.store()
        .update(None, |c| {
            c.assets.get_mut(paths[3]).unwrap().cleanup = None;
            Ok(())
        })
        .unwrap();
    let r = f.apply(input).unwrap();
    let plan = f.plan();
    assert_eq!(plan.protected, 1);
    assert_eq!(plan.items[1].risk, CleanupRisk::Protected);
    assert_eq!(plan.items[1].reasons, [ProtectReason::Used]);
    assert_eq!(plan.bytes, "different".len() as u64);
    assert!(r.batch.is_none());
    assert_eq!(
        r.skipped.iter().map(|r| r.reason).collect::<Vec<_>>(),
        [
            SkipReason::Changed,
            SkipReason::Protected,
            SkipReason::Missing,
            SkipReason::NotInBasket
        ]
    );
    let log: Value = serde_json::from_str(
        &fs::read_to_string(f.external.path().join("cleanup-log.jsonl")).unwrap(),
    )
    .unwrap();
    assert_eq!(log["action"], "apply");
    assert!(log["batch_id"].is_null());
    assert_eq!(log["bytes"], 0);
    assert!(cleanup::list(f.root()).unwrap().batches.is_empty());
}
#[test]
fn tracked_asset_sidecars_restore_and_purge_with_auditable_manifest() {
    let f = Fixture::new();
    f.asset("lab/a.png", "image");
    f.asset("lab/a.png.import", "import");
    f.asset("lab/a.png.uid", "uid");
    f.asset(".gitignore", ".repograph/\n");
    f.git(&["init", "-q"]);
    f.git(&["add", "--", "."]);
    f.git(&["commit", "-qm", "baseline"]);
    f.basket(&["lab/a.png"]);
    let catalog = fs::read(f.store().path).unwrap();
    let plan = f.plan();
    assert_eq!(plan.bytes, 14);
    assert_eq!(plan.items[0].risk, CleanupRisk::Safe);
    assert_eq!(plan.items[0].sidecars.len(), 2);
    assert!(plan.items[0].notes.iter().any(|n| n.contains("Git")));
    let batch = f.apply(confirm(plan)).unwrap().batch.unwrap();
    assert_eq!(batch.bytes, 14);
    let held = f
        .root()
        .join(".repograph/trash")
        .join(&batch.id)
        .join("files");
    for s in ["", ".import", ".uid"] {
        let p = format!("lab/a.png{s}");
        assert!(held.join(&p).is_file());
        assert!(!f.root().join(p).exists());
    }
    assert!(f.git(&["status", "--porcelain"]).contains(" D lab/a.png"));
    assert_eq!(
        fs::read_to_string(f.root().join(".repograph/trash/.gitignore")).unwrap(),
        "*\n"
    );
    let inventory = f.index().0;
    assert!(
        !inventory
            .files
            .iter()
            .any(|p| p.path.starts_with(".repograph/trash/"))
    );
    assert!(!inventory.dirs.contains_key(".repograph/trash"));
    assert_eq!(cleanup::list(f.root()).unwrap().bytes, 14);
    f.asset("lab/a.png.import", "occupied sidecar");
    let r = f.restore(&batch.id, None).unwrap();
    assert_eq!(r.skipped[0].reason, SkipReason::Occupied);
    assert!(held.join("lab/a.png").is_file());
    fs::remove_file(f.root().join("lab/a.png.import")).unwrap();
    assert_eq!(f.restore(&batch.id, None).unwrap().restored, ["lab/a.png"]);
    assert!(f.git(&["status", "--porcelain"]).is_empty());
    assert_eq!(fs::read(f.store().path).unwrap(), catalog);
    let back = cleanup::list(f.root()).unwrap();
    assert_eq!(back.bytes, 0);
    assert!(back.batches.is_empty());
    assert!(!f.root().join(".repograph/trash").join(&batch.id).exists());
    let batch = f.apply(confirm(f.plan())).unwrap().batch.unwrap();
    let trash = f.root().join(".repograph/trash").join(&batch.id);
    assert!(f.purge(&batch.id, "no").is_err() && trash.join("files/lab/a.png.uid").is_file());
    f.purge(&batch.id, &batch.id).unwrap();
    assert!(!trash.exists());
    assert_eq!(fs::read(f.store().path).unwrap(), catalog);
    let log = fs::read_to_string(f.external.path().join("cleanup-log.jsonl")).unwrap();
    let rows: Vec<Value> = log
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    assert_eq!(
        rows.iter()
            .map(|r| r["action"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["apply", "restore", "restore", "apply", "purge"]
    );
    assert_eq!(rows[1]["bytes"], 0);
    assert_eq!(rows[4]["bytes"], 14);
    assert!(rows.iter().all(|r| r["ts"].is_string()));
}
#[test]
fn missing_sidecar_in_trash_skips_entire_restore_group() {
    let f = Fixture::new();
    f.asset("lab/a.png", "img");
    f.asset("lab/a.png.uid", "side");
    f.basket(&["lab/a.png"]);
    let b = f.apply(confirm(f.plan())).unwrap().batch.unwrap();
    fs::remove_file(
        f.root()
            .join(".repograph/trash")
            .join(&b.id)
            .join("files/lab/a.png.uid"),
    )
    .unwrap();
    let r = f.restore(&b.id, None).unwrap();
    assert_eq!(r.skipped[0].reason, SkipReason::MissingInTrash);
    assert!(!f.root().join("lab/a.png").exists());
    fs::remove_dir_all(f.root().join(".repograph/trash").join(&b.id).join("files")).unwrap();
    assert_eq!(
        f.restore(&b.id, None).unwrap().skipped[0].reason,
        SkipReason::MissingInTrash
    );
}
#[cfg(unix)]
#[test]
fn refuse_asset_and_ancestor_symlink_moves_and_trash_aliases() {
    let f = Fixture::new();
    f.asset("lab/a.png", "data");
    std::os::unix::fs::symlink("a.png", f.root().join("lab/link.png")).unwrap();
    std::os::unix::fs::symlink("lab", f.root().join("alias")).unwrap();
    f.basket(&["lab/link.png", "alias/a.png", "lab/a.png"]);
    for p in ["lab/link.png", "alias/a.png"] {
        let input = CleanupApplyInput {
            items: vec![ConfirmedItem {
                path: p.into(),
                sha256: "0".repeat(64),
                ..ConfirmedItem::default()
            }],
            reason: "bad path".into(),
        };
        assert!(f.apply(input).is_err());
    }
    assert_eq!(fs::read(f.root().join("lab/a.png")).unwrap(), b"data");
    fs::remove_dir_all(f.root().join(".repograph")).unwrap();
    fs::create_dir(f.root().join(".repograph")).unwrap();
    std::os::unix::fs::symlink(f.external.path(), f.root().join(".repograph/trash")).unwrap();
    assert!(
        f.apply(CleanupApplyInput {
            items: vec![],
            reason: String::new()
        })
        .is_err()
    );
    assert!(!f.external.path().join(".gitignore").exists());
    assert!(f.purge("../lab", "../lab").is_err());
}
fn metadata_regression(explicit: bool) {
    let mut f = Fixture::new();
    f.catalog = explicit.then(|| f.root().join("review/catalog.json"));
    f.asset("lab/pic.png", "data");
    f.asset(".repograph/nested/future.md", "![pic](../../lab/pic.png)");
    f.basket(&["lab/pic.png"]);
    let cat = f.store().path;
    fs::write(
        cat.with_file_name("cleanup-log.jsonl"),
        "{\"path\":\"lab/pic.png\"}\n",
    )
    .unwrap();
    let (r, refs) = f.index();
    for p in [
        &cat,
        &cat.with_file_name("cleanup-log.jsonl"),
        &f.root().join(".repograph/nested/future.md"),
    ] {
        let absolute = p.canonicalize().unwrap();
        let rel = repograph_core::paths::repo_key(absolute.strip_prefix(&r.root).unwrap()).unwrap();
        assert!(r.file(&rel).unwrap().noise);
        assert!(refs.outbound_file(&rel).is_empty());
    }
    assert!(!refs.usage("lab/pic.png").used);
    let p = f.plan();
    assert_eq!(p.protected, 0);
    assert_eq!(p.items[0].risk, CleanupRisk::Review);
    assert!(f.apply(confirm(p)).unwrap().batch.is_some());
}
#[test]
fn default_catalog_and_future_metadata_never_protect_basket_files() {
    metadata_regression(false)
}
#[test]
fn explicit_in_repo_catalog_and_sibling_log_are_noise_not_references() {
    metadata_regression(true)
}

#[test]
fn active_catalog_cannot_be_cleaned_even_with_a_media_suffix() {
    let mut f = Fixture::new();
    f.catalog = Some(f.root().join("lab/catalog.png"));
    f.basket(&["lab/catalog.png"]);
    let original = fs::read(f.store().path).unwrap();
    let (r, refs) = f.index();
    assert!(cleanup::plan(&r, &refs, &f.store().read().unwrap().1).is_err());
    assert!(
        f.apply(CleanupApplyInput {
            items: vec![ConfirmedItem {
                path: "lab/catalog.png".into(),
                sha256: String::new(),
                ..ConfirmedItem::default()
            }],
            reason: String::new(),
        })
        .is_err()
    );
    assert_eq!(fs::read(f.store().path).unwrap(), original);
}

#[test]
fn multiple_hardlinked_basket_paths_survive_apply_and_restore() {
    let f = Fixture::new();
    let paths = ["lab/one.png", "lab/two.png", "lab/three.png"];
    f.asset(paths[0], "same inode");
    for p in &paths[1..] {
        fs::hard_link(f.root().join(paths[0]), f.root().join(p)).unwrap();
    }
    let inode = repograph_core::platform::file_tag(&fs::File::open(f.root().join(paths[0])).unwrap()).unwrap();
    f.basket(&paths);
    let b = f.apply(confirm(f.plan())).unwrap().batch.unwrap();
    assert_eq!(b.items.len(), 3);
    assert_eq!(f.restore(&b.id, None).unwrap().restored.len(), 3);
    for p in paths {
        assert_eq!(repograph_core::platform::file_tag(&fs::File::open(f.root().join(p)).unwrap()).unwrap(), inode);
    }
}

#[test]
fn restores_a_pre_transaction_engine_trash_manifest_and_drops_the_emptied_batch() {
    use sha2::{Digest, Sha256};
    let f = Fixture::new();
    let id = "tr-20261201-184500-ab12";
    let batch = format!(".repograph/trash/{id}");
    let manifest = serde_json::json!({
        "id": id, "created_at": "2026-12-01T18:45:00Z", "reason": "舊批次",
        "items": [{"path": "lab/a.png", "size": 6, "sha256": hex::encode(Sha256::digest(b"img")),
                   "sidecars": ["lab/a.png.uid"], "git": null}],
        "restored": [], "bytes": 6
    });
    f.asset(&format!("{batch}/manifest.json"), &manifest.to_string());
    f.asset(&format!("{batch}/files/lab/a.png"), "img");
    f.asset(&format!("{batch}/files/lab/a.png.uid"), "uid");
    assert_eq!(cleanup::list(f.root()).unwrap().bytes, 6);
    assert_eq!(f.restore(id, Some(vec!["lab/a.png".into()])).unwrap().restored, ["lab/a.png"]);
    assert_eq!(fs::read(f.root().join("lab/a.png")).unwrap(), b"img");
    assert_eq!(fs::read(f.root().join("lab/a.png.uid")).unwrap(), b"uid");
    assert!(cleanup::list(f.root()).unwrap().batches.is_empty());
    assert!(!f.root().join(&batch).exists());
}

#[test]
fn stem_sidecars_survive_a_change_of_cleanup_settings() {
    let f = Fixture::new();
    let main = "lab/picture.v1.png";
    let side = "lab/picture.v1.meta";
    f.asset(main, "image");
    f.asset(side, "sidecar");
    f.basket(&[main]);
    let mut settings = f.cfg();
    settings.config.cleanup.sidecars = vec!["{stem}.meta".into()];
    let repo = Repo::scan(f.root().into(), settings).unwrap();
    let refs = RefIndex::scan(&repo).unwrap();
    let store = f.store();
    let plan = cleanup::plan(&repo, &refs, &store.read().unwrap().1).unwrap();
    assert_eq!(plan.items[0].sidecars, [side]);
    let batch = cleanup::apply(f.root(), repo.settings, &store, confirm(plan)).unwrap().batch.unwrap();
    assert!(!f.root().join(side).exists());
    assert_eq!(cleanup::list(f.root()).unwrap().bytes, 12);
    assert_eq!(f.restore(&batch.id, None).unwrap().restored, [main]);
    assert_eq!(fs::read(f.root().join(side)).unwrap(), b"sidecar");
}
