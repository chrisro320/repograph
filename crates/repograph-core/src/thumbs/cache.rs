use anyhow::{Context, Result, ensure};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
pub fn ensure_outside(root: &Path, path: &Path) -> Result<()> {
    let mut p = path;
    while !p.try_exists()? {
        p = p.parent().context("cache path has no existing ancestor")?;
    }
    ensure!(
        !p.canonicalize()?.starts_with(root) && !path.starts_with(root),
        "thumbnail cache must be outside the repository"
    );
    Ok(())
}
pub fn location(root: &Path) -> Result<PathBuf> {
    let home = crate::platform::cache_dir().context("user cache directory required")?;
    let hash = Sha256::digest(root.as_os_str().as_encoded_bytes());
    let dir = home.join(format!(
        "{}-{}",
        root.file_name().and_then(|s| s.to_str()).unwrap_or("repo"),
        hex::encode(&hash[..4])
    ));
    ensure_outside(root, &dir)?;
    Ok(dir)
}
pub fn stage_jpeg(path: &Path, dest: &Path) -> Result<()> {
    if path.extension().is_some_and(|ext| ext == "jpg") { return Ok(fs::hard_link(path, dest)?); }
    let input = fs::File::open(path)?;
    let img = super::encode::decode(image::ImageReader::new(std::io::BufReader::new(input)).with_guessed_format()?)?;
    image::codecs::jpeg::JpegEncoder::new_with_quality(fs::File::create_new(dest)?, 82).encode_image(&img.into_rgb8())?;
    Ok(())
}
pub fn cached_preview(cache: &Path, f: &crate::scan::FileEntry, width: usize) -> Option<PathBuf> {
    hit(&media_stem(cache, f, f.size, f.mtime, width), super::encode::OUTPUTS)
}
pub(super) fn media_stem(cache: &Path, f: &crate::scan::FileEntry, size: u64, mtime: SystemTime, w: usize) -> PathBuf {
    if f.is_linked() {
        return stem(cache, &format!("linked\0{}\0{:x?}", f.path, f.identity.stamp()), size, mtime, w);
    }
    stem(cache, &f.path, size, mtime, w)
}
pub(super) fn stem(cache: &Path, path: &str, size: u64, mtime: SystemTime, w: usize) -> PathBuf {
    let stamp = mtime
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let key = hex::encode(Sha256::digest(format!(
        "thumb-v2|{path}|{size}|{stamp}|{w}"
    )));
    cache.join("thumbs").join(&key[..2]).join(key)
}
pub(super) fn hit(stem: &Path, extensions: &[&str]) -> Option<PathBuf> {
    extensions
        .iter()
        .map(|e| stem.with_extension(e))
        .find(|p| fs::symlink_metadata(p).is_ok_and(|s| s.is_file()))
}
