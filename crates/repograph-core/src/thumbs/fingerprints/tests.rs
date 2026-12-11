use super::*;
use crate::config::Settings;
use image::{Rgb, RgbImage};
use std::time::{Duration, UNIX_EPOCH};

fn pattern(mirror: bool) -> RgbImage {
    RgbImage::from_fn(48, 48, |x, y| {
        let x = if mirror { 47 - x } else { x };
        if (x + 3 * y) % 23 < 9 && x < 38 { Rgb([190, 72, 33]) } else { Rgb([20, 20, 20]) }
    })
}

#[test]
fn cache_reuses_unchanged_paths_and_invalidates_same_size_edits() {
    let root = tempfile::tempdir().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let p = root.path().join("subject.bmp");
    let scan = || Repo::scan(root.path().into(), Settings::inferred(root.path()).unwrap()).unwrap();
    pattern(false).save(&p).unwrap();
    let first = scan();
    let f = first.file("subject.bmp").unwrap();
    let a = FingerprintIndex::build(&first, dir.path());
    let cache = dir.path().join(CACHE);
    let mark = UNIX_EPOCH + Duration::from_secs(1_600_000_000);
    fs::OpenOptions::new().write(true).open(&cache).unwrap().set_modified(mark).unwrap();
    let warm = FingerprintIndex::build(&first, dir.path());
    assert!(warm.ready);
    assert_eq!(warm.hashes, a.hashes);
    assert_eq!(fs::metadata(&cache).unwrap().modified().unwrap(), mark);
    pattern(true).save(&p).unwrap();
    fs::OpenOptions::new().write(true).open(&p).unwrap().set_modified(f.mtime + Duration::from_secs(2)).unwrap();
    assert_eq!(f.size, fs::metadata(&p).unwrap().len());
    let updated = FingerprintIndex::build(&scan(), dir.path());
    assert_ne!(updated.hashes["subject.bmp"], a.hashes["subject.bmp"]);
}

#[test]
fn models_require_an_existing_current_thumbnail_and_never_render_one() {
    let root = tempfile::tempdir().unwrap();
    let dir = tempfile::tempdir().unwrap();
    fs::write(root.path().join("part.glb"), "not raster data").unwrap();
    let repo = Repo::scan(root.path().into(), Settings::inferred(root.path()).unwrap()).unwrap();
    assert!(FingerprintIndex::build(&repo, dir.path()).hashes.is_empty());
    assert!(!dir.path().join("thumbs").exists());
    let f = repo.file("part.glb").unwrap();
    let thumb = cache::stem(dir.path(), &f.path, f.size, f.mtime, 320).with_extension("jpg");
    fs::create_dir_all(thumb.parent().unwrap()).unwrap();
    pattern(false).save(&thumb).unwrap();
    let first = FingerprintIndex::build(&repo, dir.path());
    assert_eq!(first.hashes.len(), 1);
}
