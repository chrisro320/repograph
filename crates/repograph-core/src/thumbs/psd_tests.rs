use super::*;
use crate::{api::FileKind, config::Settings};
use image::{DynamicImage, ImageBuffer, ImageFormat, Rgb, Rgba};
use std::io::Cursor;

fn fixture(version: u16, depth: u16, mode: u16, channels: &[&[u16]], rle: bool) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(b"8BPS");
    out.extend_from_slice(&version.to_be_bytes());
    out.extend_from_slice(&[0; 6]);
    out.extend_from_slice(&(channels.len() as u16).to_be_bytes());
    out.extend_from_slice(&2u32.to_be_bytes());
    out.extend_from_slice(&2u32.to_be_bytes());
    out.extend_from_slice(&depth.to_be_bytes());
    out.extend_from_slice(&mode.to_be_bytes());
    out.extend_from_slice(&0u32.to_be_bytes());
    out.extend_from_slice(&0u32.to_be_bytes());
    if version == 2 { out.extend_from_slice(&0u64.to_be_bytes()); } else { out.extend_from_slice(&0u32.to_be_bytes()); }
    out.extend_from_slice(&(u16::from(rle)).to_be_bytes());
    let mut rows = Vec::new();
    for channel in channels {
        for row in channel.chunks_exact(2) {
            let mut bytes = Vec::new();
            for value in row {
                if depth == 16 { bytes.extend_from_slice(&value.to_be_bytes()); } else { bytes.push((value >> 8) as u8); }
            }
            if rle {
                let mut packed = vec![(bytes.len() - 1) as u8];
                packed.extend_from_slice(&bytes);
                rows.push(packed);
            } else { rows.push(bytes); }
        }
    }
    if rle {
        for row in &rows {
            if version == 2 { out.extend_from_slice(&(row.len() as u32).to_be_bytes()); }
            else { out.extend_from_slice(&(row.len() as u16).to_be_bytes()); }
        }
    }
    for row in rows { out.extend_from_slice(&row); }
    out
}

fn decode(bytes: &[u8]) -> image::ImageResult<DynamicImage> {
    let file = tempfile::NamedTempFile::new().unwrap();
    fs::write(file.path(), bytes).unwrap();
    psd::decode(file.as_file())
}

#[test]
fn photoshop_rgb_and_grayscale_raw_and_rle() {
    let r = [0x1122, 0x3344, 0x5566, 0x7788];
    let g = [0xaabb, 0xbbcc, 0xccdd, 0xddee];
    let b = [0x9988, 0x8877, 0x7766, 0x6655];
    let a = [0x00ff, 0x40ff, 0x80ff, 0xffff];
    for version in [1, 2] {
        for depth in [8, 16] {
            for rle in [false, true] {
                let rgb = decode(&fixture(version, depth, 3, &[&r, &g, &b], rle)).unwrap().to_rgba8();
                let rgba = decode(&fixture(version, depth, 3, &[&r, &g, &b, &a], rle)).unwrap().to_rgba8();
                let gray = decode(&fixture(version, depth, 1, &[&r], rle)).unwrap().to_rgba8();
                let graya = decode(&fixture(version, depth, 1, &[&r, &a], rle)).unwrap().to_rgba8();
                for i in 0..4 {
                    let at = (i as u32 % 2, i as u32 / 2);
                    assert_eq!(rgb.get_pixel(at.0, at.1).0, [(r[i] >> 8) as u8, (g[i] >> 8) as u8, (b[i] >> 8) as u8, 255]);
                    assert_eq!(rgba.get_pixel(at.0, at.1).0, [(r[i] >> 8) as u8, (g[i] >> 8) as u8, (b[i] >> 8) as u8, (a[i] >> 8) as u8]);
                    assert_eq!(gray.get_pixel(at.0, at.1).0, [(r[i] >> 8) as u8, (r[i] >> 8) as u8, (r[i] >> 8) as u8, 255]);
                    assert_eq!(graya.get_pixel(at.0, at.1).0, [(r[i] >> 8) as u8, (r[i] >> 8) as u8, (r[i] >> 8) as u8, (a[i] >> 8) as u8]);
                }
            }
        }
    }
}

#[test]
fn photoshop_cmyk_and_alpha_render_from_merged_channels() {
    let c = [0xff00, 0x8000, 0x4000, 0x0000];
    let m = [0x8000; 4];
    let y = [0xff00; 4];
    let k = [0x8000; 4];
    let a = [0xff00, 0x8000, 0x4000, 0x0000];
    for depth in [8, 16] {
        for rle in [false, true] {
            let image = decode(&fixture(1, depth, 4, &[&c, &m, &y, &k, &a], rle)).unwrap().to_rgba8();
            assert_eq!(image.get_pixel(0, 0).0, [128, 64, 128, 255]);
            assert_eq!(image.get_pixel(1, 0).0, [64, 64, 128, 128]);
            assert_eq!(image.get_pixel(1, 1).0, [0, 64, 128, 0]);
        }
    }
}

#[test]
fn photoshop_packbits_repetitions_and_truncated_rows() {
    let plane = [0x7f00; 4];
    let mut bytes = fixture(1, 8, 1, &[&plane], true);
    let table = 40;
    bytes[table..table + 4].copy_from_slice(&[0, 2, 0, 2]);
    bytes.truncate(table + 4);
    bytes.extend_from_slice(&[255, 0x7f, 255, 0x7f]);
    assert_eq!(decode(&bytes).unwrap().to_rgba8().get_pixel(1, 1).0, [127, 127, 127, 255]);
    bytes.pop();
    assert!(decode(&bytes).is_err());
}

#[test]
fn photoshop_falls_back_to_embedded_jpeg() {
    let plane = [0xff00; 4];
    let original = fixture(1, 8, 1, &[&plane], false);
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new(&mut jpeg)
        .encode_image(&DynamicImage::ImageRgb8(ImageBuffer::from_pixel(3, 2, Rgb([23, 45, 67])))).unwrap();
    let mut resource = Vec::new();
    resource.extend_from_slice(b"8BIM");
    resource.extend_from_slice(&1036u16.to_be_bytes());
    resource.extend_from_slice(&[0, 0]);
    resource.extend_from_slice(&(28u32 + jpeg.len() as u32).to_be_bytes());
    for value in [1u32, 3, 2, 12, 24, jpeg.len() as u32] { resource.extend_from_slice(&value.to_be_bytes()); }
    resource.extend_from_slice(&24u16.to_be_bytes());
    resource.extend_from_slice(&1u16.to_be_bytes());
    resource.extend_from_slice(&jpeg);
    if (28 + jpeg.len()) % 2 != 0 { resource.push(0); }
    let mut bytes = original[..30].to_vec();
    bytes.extend_from_slice(&(resource.len() as u32).to_be_bytes());
    bytes.extend_from_slice(&resource);
    bytes.extend_from_slice(&0u32.to_be_bytes());
    bytes.extend_from_slice(&2u16.to_be_bytes());
    assert_eq!(decode(&bytes).unwrap().to_rgb8().dimensions(), (3, 2));
    bytes.truncate(34);
    assert!(decode(&bytes).is_err());
}

#[test]
fn photoshop_bounds_are_checked_before_allocation() {
    let plane = [0u16; 4];
    let mut bytes = fixture(1, 8, 1, &[&plane], false);
    bytes[14..18].copy_from_slice(&20_000u32.to_be_bytes());
    bytes[18..22].copy_from_slice(&20_000u32.to_be_bytes());
    assert!(decode(&bytes).is_err());
    bytes[18..22].copy_from_slice(&20_001u32.to_be_bytes());
    assert!(decode(&bytes).is_err());
}

#[test]
fn photoshop_is_scanned_and_thumbnailed() {
    let root = tempfile::tempdir().unwrap();
    let cache = tempfile::tempdir().unwrap();
    let plane = [0xff00; 4];
    fs::write(root.path().join("image.PSD"), fixture(1, 8, 3, &[&plane, &plane, &plane], true)).unwrap();
    let repo = Repo::scan(root.path().into(), Settings::inferred(root.path()).unwrap()).unwrap();
    let file = repo.file("image.PSD").unwrap();
    assert_eq!(file.kind, FileKind::Image);
    assert_eq!((file.width, file.height), (Some(2), Some(2)));
    let Thumbnail::Cached(path) = Thumbnails::new().unwrap().get(&repo, cache.path(), "image.PSD", 160).unwrap() else { panic!("expected thumbnail") };
    assert_eq!(image::open(path).unwrap().to_rgb8().dimensions(), (2, 2));
}

#[test]
fn ffmpeg_video_and_avif_posters_use_bounded_pipeline() {
    if std::process::Command::new("ffmpeg").arg("-version").output().is_err() { return; }
    let root = tempfile::tempdir().unwrap();
    let cache = tempfile::tempdir().unwrap();
    let mut generated = Vec::new();
    for (ext, codec) in [("webm", "libvpx"), ("mkv", "ffv1"), ("avif", "libaom-av1")] {
        let path = root.path().join(format!("clip.{ext}"));
        let result = std::process::Command::new("ffmpeg").args(["-v", "error", "-f", "lavfi", "-i",
            "color=red:s=32x24:d=0.04", "-frames:v", "1", "-c:v", codec, "-y"])
            .arg(&path).output().unwrap();
        if result.status.success() { generated.push(ext); }
    }
    let repo = Repo::scan(root.path().into(), Settings::inferred(root.path()).unwrap()).unwrap();
    let service = Thumbnails::new().unwrap();
    eprintln!("poster fixtures: {}", generated.join(", "));
    for ext in generated {
        let path = format!("clip.{ext}");
        let Thumbnail::Cached(file) = service.get(&repo, cache.path(), &path, 160).unwrap() else { panic!("expected encoded poster for {ext}") };
        assert_eq!(image::open(file).unwrap().to_rgb8().dimensions(), (32, 24));
    }
}

#[test]
fn extended_image_codecs_and_full_size_render() {
    let root = tempfile::tempdir().unwrap();
    let cache = tempfile::tempdir().unwrap();
    let image = DynamicImage::ImageRgb8(ImageBuffer::from_pixel(64, 32, Rgb([80, 120, 160])));
    for (ext, format) in [("tiff", ImageFormat::Tiff), ("qoi", ImageFormat::Qoi), ("ico", ImageFormat::Ico), ("pnm", ImageFormat::Pnm)] {
        let mut bytes = Cursor::new(Vec::new());
        if format == ImageFormat::Ico { DynamicImage::ImageRgba8(image.to_rgba8()).write_to(&mut bytes, format).unwrap(); }
        else { image.write_to(&mut bytes, format).unwrap(); }
        fs::write(root.path().join(format!("image.{ext}")), bytes.into_inner()).unwrap();
    }
    let float_image = DynamicImage::ImageRgb32F(ImageBuffer::from_pixel(64, 32, Rgb([0.3f32, 0.5, 0.7])));
    for (ext, format) in [("exr", ImageFormat::OpenExr), ("hdr", ImageFormat::Hdr)] {
        let mut bytes = Cursor::new(Vec::new());
        float_image.write_to(&mut bytes, format).unwrap();
        fs::write(root.path().join(format!("image.{ext}")), bytes.into_inner()).unwrap();
    }
    let mut dds = b"DDS ".to_vec();
    for value in [124u32, 0x1007, 4, 4, 8, 0, 0] { dds.extend_from_slice(&value.to_le_bytes()); }
    dds.extend_from_slice(&[0; 44]);
    dds.extend_from_slice(&32u32.to_le_bytes());
    dds.extend_from_slice(&4u32.to_le_bytes());
    dds.extend_from_slice(b"DXT1");
    dds.extend_from_slice(&[0; 20]);
    dds.extend_from_slice(&0x1000u32.to_le_bytes());
    dds.extend_from_slice(&[0; 16]);
    dds.extend_from_slice(&[0, 0xf8, 0xe0, 7, 0, 0, 0, 0]);
    fs::write(root.path().join("image.dds"), dds).unwrap();
    ImageBuffer::from_pixel(1100, 2, Rgba([1u8, 2, 3, 80])).save(root.path().join("wide.tga")).unwrap();
    let repo = Repo::scan(root.path().into(), Settings::inferred(root.path()).unwrap()).unwrap();
    let service = Thumbnails::new().unwrap();
    for ext in ["tiff", "qoi", "ico", "pnm", "exr", "hdr", "dds"] {
        let path = format!("image.{ext}");
        assert_eq!(repo.file(&path).unwrap().kind, FileKind::Image);
        let Thumbnail::Cached(file) = service.get(&repo, cache.path(), &path, 160).unwrap() else { panic!("expected thumbnail") };
        assert_eq!(image::open(file).unwrap().to_rgb8().dimensions(), if ext == "dds" { (4, 4) } else { (64, 32) });
    }
    let Thumbnail::Cached(thumb) = service.get(&repo, cache.path(), "wide.tga", 1024).unwrap() else { panic!("expected thumbnail") };
    let Thumbnail::Cached(full) = service.get_full(&repo, cache.path(), "wide.tga").unwrap() else { panic!("expected full render") };
    assert_eq!(image::open(thumb).unwrap().width(), 1024);
    assert_eq!(image::open(&full).unwrap().to_rgba8().get_pixel(0, 0).0, [1, 2, 3, 80]);
    assert_eq!(image::open(&full).unwrap().width(), 1100);
}
