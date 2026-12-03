use crate::{config::Settings, docs::Docs, refs::index::RefIndex, scan::Repo};
use anyhow::Result;
use std::{path::PathBuf, sync::Arc};
pub struct Index {
    pub repo: Arc<Repo>,
    pub refs: Arc<RefIndex>,
    pub docs: Docs,
    pub units: crate::units::Units,
}
impl Index {
    pub fn build(root: PathBuf, cfg: Settings) -> Result<Self> {
        let mut repo = Repo::scan(root, cfg)?;
        let docs = Docs::scan(&repo)?;
        let units = crate::units::Units::scan(&mut repo, &docs)?;
        let repo = Arc::new(repo);
        let refs = Arc::new(RefIndex::scan_with(&repo, |p| docs.source(p))?);
        Ok(Self {
            repo,
            refs,
            docs,
            units,
        })
    }
}
