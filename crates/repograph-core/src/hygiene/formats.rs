use crate::{api::FormatMismatch, identity::Identity, kinds::extension, media::Format, scan::Repo};
use anyhow::{Result, ensure};
use rayon::prelude::*;
use std::sync::atomic::{AtomicBool, Ordering};
pub(super) fn mismatches(repo: &Repo, cancelled: &AtomicBool) -> Result<Vec<FormatMismatch>> {
    repo.files
        .par_iter()
        .filter_map(|f| {
            let ext = extension(&f.path);
            let expected = Format::audited(ext)?;
            let inspect = || -> Result<Option<FormatMismatch>> {
                ensure!(
                    !cancelled.load(Ordering::Relaxed),
                    "superseded hygiene generation"
                );
                let input = match repo.open(&f.path) {
                    Err(e) if crate::error::vanished(&e) => return Ok(None),
                    r => r?,
                };
                let Some(detected) = Format::probe(&input)? else {
                    return Ok(None);
                };
                if detected == expected || Identity::of(&input.metadata()?) != f.identity {
                    return Ok(None);
                }
                Ok(Some(FormatMismatch {
                    path: f.path.clone(),
                    ext: ext.to_ascii_lowercase(),
                    detected: detected.ext(),
                    size: f.size,
                    zone: repo.zone(f.zone).map(|(id, _)| id.to_string()),
                    noise: f.noise,
                }))
            };
            inspect().transpose()
        })
        .collect()
}
