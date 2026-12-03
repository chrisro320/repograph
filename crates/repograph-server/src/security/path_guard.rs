use anyhow::Result;
use repograph_core::{paths::normalize, scan::Repo};
pub(crate) fn safe<'a>(repo: &Repo, path: &'a str) -> Result<std::borrow::Cow<'a, str>> {
    let p = normalize(path)?;
    repo.disk(&p)?;
    Ok(p)
}
