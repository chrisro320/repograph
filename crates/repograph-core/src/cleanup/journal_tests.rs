use super::{disk::Dir, journal, recovery, store};
use crate::{api::*, catalog::CatalogStore, cleanup, config::Settings, identity::Identity};
use sha2::{Digest, Sha256};
use std::fs;

fn item(path: &str, data: &[u8], side: &[&str]) -> TrashItem {
    TrashItem {
        path: path.into(),
        sha256: hex::encode(Sha256::digest(data)),
        size: data.len() as u64 + side.len() as u64 * 4,
        sidecars: side.iter().map(|s| s.to_string()).collect(),
        git: None,
    }
}

#[test]
fn partial_apply_journals_only_stranded_files_and_restores_them_without_overwriting() {
    for stranded in ["image.png", "image.png.uid"] {
        let d = tempfile::tempdir().unwrap();
        let root = d.path();
        let cfg = Settings::inferred(root).unwrap();
        let catalog = CatalogStore::new(root, &cfg.config.scan, None).unwrap();
        let original = Dir::at(root).unwrap();
        for (p, data) in [
            ("image.png", "primary"),
            ("image.png.uid", "side"),
            ("next.png", "next"),
        ] {
            fs::write(root.join(p), data).unwrap();
        }
        let id = store::new_id();
        let batch = TrashBatch {
            id: id.clone(),
            created_at: timestamp(std::time::SystemTime::now()),
            reason: "test".into(),
            items: vec![
                item("image.png", b"primary", &["image.png.uid"]),
                item("next.png", b"next", &[]),
            ],
            restored: vec![],
            bytes: 15,
        };
        let err = store::write(root, &catalog, |trash, _, log| {
            journal::execute(trash, batch, log, |tx, files, batch| {
                // The journal is readable and durable before the first byte is moved.
                let disk: TrashBatch = serde_json::from_slice(&fs::read(
                    root.join(".repograph/trash")
                        .join(&id)
                        .join("manifest.json"),
                )?)?;
                assert_eq!(disk.items.len(), batch.items.len());
                for p in ["image.png", "image.png.uid", "next.png"] {
                    let src = original.end(p, false)?;
                    let identity = Identity::of(&src.open()?.metadata()?);
                    if p == "next.png" {
                        fs::write(root.join(stranded), b"replacement")?;
                        fs::remove_file(root.join(p))?;
                    }
                    tx.move_one(src, files.end(p, false)?, identity)?;
                }
                Ok(())
            })
        })
        .err()
        .unwrap();
        assert!(err.to_string().contains("rollback incomplete"));
        let listed = cleanup::list(root).unwrap();
        assert_eq!(listed.batches.len(), 1);
        let retained = &listed.batches[0].items;
        assert_eq!(retained.len(), 1);
        assert_eq!(retained[0].path, stranded);
        assert!(retained[0].sidecars.is_empty());
        let expected = if stranded.ends_with(".uid") {
            "side"
        } else {
            "primary"
        };
        assert_eq!(listed.bytes, expected.len() as u64);
        assert_eq!(retained[0].sha256, hex::encode(Sha256::digest(expected)));
        let input = || RestoreInput {
            batch_id: id.clone(),
            paths: None,
        };
        assert_eq!(
            cleanup::restore(root, &cfg, &catalog, input())
                .unwrap()
                .skipped[0]
                .reason,
            SkipReason::Occupied
        );
        assert_eq!(fs::read(root.join(stranded)).unwrap(), b"replacement");
        fs::remove_file(root.join(stranded)).unwrap();
        assert_eq!(
            cleanup::restore(root, &cfg, &catalog, input())
                .unwrap()
                .restored,
            [stranded]
        );
        assert_eq!(fs::read(root.join(stranded)).unwrap(), expected.as_bytes());
        assert_eq!(cleanup::list(root).unwrap().bytes, 0);
    }
}

#[test]
fn unfinished_journal_exposes_only_held_paths_without_mutating_on_list() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    let cfg = Settings::inferred(root).unwrap();
    let c = CatalogStore::new(root, &cfg.config.scan, None).unwrap();
    let trash = store::trash_dir(root, true).unwrap();
    let id = store::new_id();
    let dir = trash.create_new(&id).unwrap();
    let files = dir.child("files", true).unwrap();
    dir.atomic(recovery::MARKER, b"").unwrap();
    let batch = TrashBatch {
        id: id.clone(),
        created_at: timestamp(std::time::SystemTime::now()),
        reason: "test".into(),
        items: vec![item("a.png", b"abc", &["a.png.uid"])],
        restored: vec![],
        bytes: 7,
    };
    store::save(&dir, &batch).unwrap();
    fs::write(files.proc_path().join("a.png"), b"abc").unwrap();
    fs::write(root.join("a.png.uid"), b"side").unwrap();
    assert_eq!(cleanup::list(root).unwrap().bytes, 3);
    assert!(recovery::pending(&dir).unwrap());
    assert_eq!(
        cleanup::restore(
            root,
            &cfg,
            &c,
            RestoreInput {
                batch_id: id,
                paths: None
            }
        )
        .unwrap()
        .restored,
        ["a.png"]
    );
    assert!(!recovery::pending(&dir).unwrap());
    assert_eq!(fs::read(root.join("a.png.uid")).unwrap(), b"side");
}
