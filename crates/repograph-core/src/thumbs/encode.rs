use crate::{
    api::FileKind,
    error::{DomainError, missing},
    media::Format,
};
use anyhow::Result;
use image::{
    DynamicImage, ImageEncoder,
    codecs::{jpeg::JpegEncoder, webp::WebPEncoder},
};
use std::{
    fs::File,
    io::{BufReader, BufWriter, Write},
    process::{Command, Stdio},
};
const JPEG: &str = "jpg";
const WEBP: &str = "webp";
pub(super) const OUTPUTS: &[&str] = &[JPEG, WEBP];
fn poster(input: &File, webm: bool, w: u32) -> Result<DynamicImage> {
    let format = if webm { "matroska" } else { "mov" };
    let out = Command::new("ffmpeg")
        .args([
            "-nostdin",
            "-v",
            "error",
            "-protocol_whitelist",
            "file,pipe",
            "-threads",
            "1",
            "-filter_threads",
            "1",
            "-f",
            format,
            "-i",
        ])
        .arg("/proc/self/fd/0")
        .args([
            "-an",
            "-sn",
            "-dn",
            "-frames:v",
            "1",
            "-vf",
            &format!("scale='min({w},iw)':-1"),
            "-f",
            "image2pipe",
            "-c:v",
            "png",
            "pipe:1",
        ])
        .stdin(Stdio::from(input.try_clone()?))
        .output()
        .map_err(|e| missing(format!("video poster unavailable: {e}")))?;
    if !out.status.success() {
        return Err(DomainError::Undecodable("no decodable video frame".into()).into());
    }
    image::load_from_memory_with_format(&out.stdout, image::ImageFormat::Png)
        .map_err(|e| DomainError::Undecodable(e.to_string()).into())
}
pub(super) fn generate(
    input: &File,
    format: Option<Format>,
    kind: FileKind,
    w: u32,
    out: &mut File,
) -> Result<&'static str> {
    let video = matches!(format, Some(Format::Mp4 | Format::Mov | Format::Webm))
        || format.is_none() && kind == FileKind::Video;
    let img = if video {
        poster(input, format == Some(Format::Webm), w)?
    } else {
        let reader = image::ImageReader::new(BufReader::new(input));
        // TGA has no universal magic; media::Format checks its required header fields.
        let reader = if format == Some(Format::Tga) {
            image::ImageReader::with_format(reader.into_inner(), image::ImageFormat::Tga)
        } else {
            reader.with_guessed_format()?
        };
        reader
            .decode()
            .map_err(|e| DomainError::Undecodable(e.to_string()))?
    };
    let alpha = img.color().has_alpha() && !video;
    let img = if img.width() > w {
        let h = ((u64::from(img.height()) * u64::from(w) + u64::from(img.width() / 2))
            / u64::from(img.width()))
        .max(1) as u32;
        img.thumbnail_exact(w, h)
    } else {
        img
    };
    let mut out = BufWriter::new(out);
    let ext = if alpha {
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
