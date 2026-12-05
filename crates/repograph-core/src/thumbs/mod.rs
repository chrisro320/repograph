pub mod cache;
pub(crate) mod encode;
pub mod fingerprints;
mod poster;
mod single_flight;
use crate::{api::FileKind, error::missing, media::Format, scan::Repo};
use anyhow::Result;
use rayon::ThreadPool;
use single_flight::Flights;
use std::{
    fs,
    path::{Path, PathBuf},
};
const WIDTHS: [usize; 4] = [160, 320, 640, 1024];
pub enum Thumbnail {
    Original(fs::File),
    Cached(PathBuf),
}
pub struct Thumbnails {
    pool: ThreadPool,
    flights: Flights,
}
fn validate_source(
    repo: &Repo,
    p: &str,
    input: &fs::File,
    version: crate::identity::Identity,
) -> Result<()> {
    if crate::identity::Identity::of(&input.metadata()?) != version
        || crate::identity::Identity::of(&repo.open(p)?.metadata()?) != version
    {
        return Err(crate::error::DomainError::SourceChanged(p.into()).into());
    }
    Ok(())
}
impl Thumbnails {
    pub fn new() -> Result<Self> {
        Ok(Self {
            pool: rayon::ThreadPoolBuilder::new()
                .num_threads(
                    std::thread::available_parallelism()?.get().div_ceil(2).clamp(2, 6),
                )
                .thread_name(|n| format!("repograph-thumb-{n}"))
                .build()?,
            flights: Flights::default(),
        })
    }
    pub fn get(&self, repo: &Repo, cache: &Path, p: &str, w: usize) -> Result<Thumbnail> {
        let f = repo.file(p).ok_or_else(|| missing(p))?;
        if !matches!(f.kind, FileKind::Image | FileKind::Video) {
            return Err(missing("no preview for this media kind"));
        }
        let input = repo.open(p)?;
        let format = Format::probe(&input)?;
        if matches!(format, Some(Format::Svg | Format::Avif)) {
            return Ok(Thumbnail::Original(input));
        }
        let w = WIDTHS
            .into_iter()
            .find(|&n| n >= w)
            .unwrap_or(1024);
        let m = input.metadata()?;
        let version = crate::identity::Identity::of(&m);
        let stem = cache::stem(cache, p, m.len(), m.modified()?, w);
        if let Some(path) = cache::hit(&stem, encode::OUTPUTS) {
            return Ok(Thumbnail::Cached(path));
        }
        self.flights
            .run(&stem, || {
                if let Some(path) = cache::hit(&stem, encode::OUTPUTS) {
                    return Ok(path);
                }
                let parent = stem.parent().unwrap();
                cache::ensure_outside(&repo.root, parent)?;
                fs::create_dir_all(parent)?;
                let mut tmp = tempfile::NamedTempFile::new_in(parent)?;
                let ext = self.pool.install(|| {
                    encode::generate(&input, format, f.kind, w as u32, tmp.as_file_mut())
                })?;
                validate_source(repo, p, &input, version)?;
                let path = stem.with_extension(ext);
                tmp.persist(&path)?;
                Ok(path)
            })
            .map(Thumbnail::Cached)
    }
}
#[cfg(test)]
mod tests;
