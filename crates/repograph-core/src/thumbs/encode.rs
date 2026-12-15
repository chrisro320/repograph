use crate::{api::FileKind, error::DomainError, media::Format};
use anyhow::Result;
use image::{
    DynamicImage, ImageEncoder,
    codecs::{jpeg::JpegEncoder, webp::WebPEncoder},
};
use std::{
    fs::File,
    io::{BufRead, BufReader, BufWriter, Seek, Write},
};
const JPEG: &str = "jpg";
const WEBP: &str = "webp";
pub(super) const OUTPUTS: &[&str] = &[JPEG, WEBP];
fn limits() -> image::Limits {
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(20_000);
    limits.max_image_height = Some(20_000);
    limits.max_alloc = Some(512 * 1024 * 1024);
    limits
}
pub(super) fn decode<R: BufRead + Seek>(mut reader: image::ImageReader<R>) -> Result<DynamicImage> {
    reader.limits(limits());
    reader
        .decode()
        .map_err(|e| DomainError::Undecodable(e.to_string()).into())
}
pub(crate) fn raster_image(
    input: &File,
    format: Option<Format>,
) -> std::result::Result<DynamicImage, image::ImageError> {
    if format == Some(Format::Psd) {
        return super::psd::decode(input);
    }
    let reader = image::ImageReader::new(BufReader::new(input));
    let mut reader = if format == Some(Format::Tga) {
        image::ImageReader::with_format(reader.into_inner(), image::ImageFormat::Tga)
    } else {
        reader.with_guessed_format()?
    };
    reader.limits(limits());
    reader.decode()
}
pub(super) fn raster(input: &File, format: Option<Format>) -> Result<DynamicImage> {
    raster_image(input, format).map_err(|e| match e {
        image::ImageError::IoError(io) => io.into(),
        other => DomainError::Undecodable(other.to_string()).into(),
    })
}

fn has_transparency(img: &DynamicImage) -> bool {
    match img {
        DynamicImage::ImageLumaA8(img) => img.pixels().any(|p| p[1] != u8::MAX),
        DynamicImage::ImageLumaA16(img) => img.pixels().any(|p| p[1] != u16::MAX),
        DynamicImage::ImageRgba8(img) => img.pixels().any(|p| p[3] != u8::MAX),
        DynamicImage::ImageRgba16(img) => img.pixels().any(|p| p[3] != u16::MAX),
        DynamicImage::ImageRgba32F(img) => img.pixels().any(|p| p[3] < 1.0),
        _ => false,
    }
}

pub(super) fn generate(
    input: &File,
    format: Option<Format>,
    kind: FileKind,
    w: u32,
    out: &mut File,
) -> Result<&'static str> {
    let video = matches!(format, Some(Format::Mp4 | Format::Mov | Format::Webm | Format::Mkv))
        || format.is_none() && kind == FileKind::Video;
    let img = if video || format == Some(Format::Avif) {
        super::poster::frame(input, matches!(format, Some(Format::Webm | Format::Mkv)), w)?
    } else {
        raster(input, format)?
    };
    let img = if img.width() > w {
        let h = ((u64::from(img.height()) * u64::from(w) + u64::from(img.width() / 2))
            / u64::from(img.width()))
        .max(1) as u32;
        img.thumbnail_exact(w, h)
    } else {
        img
    };
    let mut out = BufWriter::new(out);
    let ext = if !video && has_transparency(&img) {
        let img = img.into_rgba8();
        WebPEncoder::new_lossless(&mut out).write_image(
            img.as_raw(),
            img.width(),
            img.height(),
            image::ExtendedColorType::Rgba8,
        )?;
        WEBP
    } else {
        JpegEncoder::new_with_quality(&mut out, 82).encode_image(&img)?;
        JPEG
    };
    out.flush()?;
    Ok(ext)
}
