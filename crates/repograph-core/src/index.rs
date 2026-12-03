use crate::{config::Settings, docs::Docs, hygiene::HygieneJob, refs::index::RefIndex, scan::Repo};
use anyhow::Result;
use std::{path::PathBuf, sync::Arc};
pub struct Index {
    pub repo: Arc<Repo>,
    pub refs: Arc<RefIndex>,
    pub docs: Docs,
    pub hygiene: HygieneJob,
}
impl Index {
    pub fn build(root: PathBuf, cfg: Settings) -> Result<Self> {
        let repo = Arc::new(Repo::scan(root, cfg)?);
        let docs = Docs::scan(&repo)?;
        let refs = Arc::new(RefIndex::scan_with(&repo, |p| docs.source(p))?);
        let hygiene = HygieneJob::start(repo.clone(), refs.clone())?;
        Ok(Self {
            repo,
            refs,
            docs,
            hygiene,
        })
    }
}
