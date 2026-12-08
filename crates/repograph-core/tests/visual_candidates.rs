use image::{Rgb, RgbImage};
use repograph_core::{
    api::CatalogFile, config::Settings, scan::Repo, sets, thumbs::fingerprints::FingerprintIndex,
};
use std::fs;

#[test]
fn framed_pictures_can_extend_one_subject_but_a_common_template_is_not_a_set() {
    let root = tempfile::tempdir().unwrap();
    let cache = tempfile::tempdir().unwrap();
    let dir = root.path();
    for folder in ["images", "export", "art"] {
        fs::create_dir(dir.join(folder)).unwrap();
    }
    let picture = |subject| {
        RgbImage::from_fn(64, 64, |x, y| {
            let edge = x.min(y).min(63 - x).min(63 - y);
            let bright = match subject {
                0 => (x + 2 * y) % 17 < 7,
                1 => (63 - x + y) % 13 < 5,
                _ => x.abs_diff(29) + y.abs_diff(27) < 14,
            };
            if (3..8).contains(&edge) || edge >= 16 && bright {
                Rgb([210, 142, 60])
            } else {
                Rgb([15, 18, 23])
            }
        })
    };
    for n in 0..14 {
        picture(0).save(dir.join(format!("images/{n}.png"))).unwrap();
    }
    for p in ["export/dial-front.png", "images/20.png"] {
        picture(1).save(dir.join(p)).unwrap();
    }
    fs::write(dir.join("art/dial-back.glb"), "model").unwrap();
    for p in ["export/30.png", "images/31.png"] {
        picture(2).save(dir.join(p)).unwrap();
    }
    fs::write(dir.join("repograph.toml"), "use=['visual-assets']").unwrap();
    let repo = Repo::scan(dir.into(), Settings::load(dir, None).unwrap()).unwrap();
    let prints = FingerprintIndex::build(&repo, cache.path());
    let batch = sets::candidates(&repo, &CatalogFile::default(), false, &prints);
    assert_eq!(batch.items.len(), 2);
    assert!(batch.items.iter().all(|g| g.clues.iter().any(|c| c.contains("圖像相近"))));
    assert!(batch.items.iter().any(|g| g.paths == ["art/dial-back.glb", "export/dial-front.png", "images/20.png"]));
    assert!(batch.items.iter().any(|g| g.paths == ["export/30.png", "images/31.png"]));
}
