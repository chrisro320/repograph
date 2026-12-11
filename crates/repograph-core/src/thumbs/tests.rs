use super::*;
use crate::{config::Settings, identity::Identity};
use image::{ImageBuffer, Rgb, Rgba};
#[test]
fn changed_thumbnail_source_is_rejected_before_cache_publication() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    fs::write(root.join("tile.png"), b"old").unwrap();
    let repo = Repo::scan(root.into(), Settings::inferred(root).unwrap()).unwrap();
    let original = repo.open("tile.png").unwrap();
    let id = Identity::file(&original).unwrap();
    #[cfg(unix)]
    {
        fs::write(root.join("new"), b"new").unwrap();
        fs::rename(root.join("new"), root.join("tile.png")).unwrap();
    }
    #[cfg(windows)]
    fs::write(root.join("tile.png"), b"changed content").unwrap();
    assert!(matches!(
        validate_source(&repo, "tile.png", &original, id)
            .unwrap_err()
            .downcast_ref::<crate::error::DomainError>(),
        Some(crate::error::DomainError::SourceChanged(_))
    ));
}
#[test]
fn thumbnail_width_snaps_and_alpha_is_preserved() {
    let d = tempfile::tempdir().unwrap();
    let cache = tempfile::tempdir().unwrap();
    let root = d.path();
    ImageBuffer::from_pixel(400, 200, Rgba([1u8, 2, 3, 50]))
        .save(root.join("alpha.png"))
        .unwrap();
    ImageBuffer::from_pixel(8, 4, Rgb([1u8, 2, 3]))
        .save(root.join("opaque.png"))
        .unwrap();
    ImageBuffer::from_pixel(400, 200, Rgba([1u8, 2, 3, 255]))
        .save(root.join("opaque-rgba.png"))
        .unwrap();
    let repo = Repo::scan(root.into(), Settings::inferred(root).unwrap()).unwrap();
    let service = Thumbnails::new().unwrap();
    for (src, ext, size) in [
        ("alpha.png", "webp", (320, 160)),
        ("opaque.png", "jpg", (8, 4)),
        ("opaque-rgba.png", "jpg", (320, 160)),
    ] {
        let Thumbnail::Cached(file) = service.get(&repo, cache.path(), src, 161).unwrap() else {
            panic!("expected encoded thumbnail")
        };
        assert_eq!(file.extension().unwrap(), ext);
        assert_eq!(
            image::ImageReader::open(&file)
                .unwrap()
                .with_guessed_format()
                .unwrap()
                .format(),
            Some(if ext == "webp" {
                image::ImageFormat::WebP
            } else {
                image::ImageFormat::Jpeg
            })
        );
        assert_eq!(image::image_dimensions(&file).unwrap(), size);
        if ext == "webp" {
            assert_eq!(
                image::open(&file).unwrap().into_rgba8().get_pixel(0, 0)[3],
                50
            );
        }
    }
}
