use crate::{config::Settings, docs::Docs, refs::index::RefIndex, scan::Repo};
use anyhow::Result;
use std::{path::PathBuf, sync::Arc};
pub struct Index {
    pub repo: Arc<Repo>,
    pub refs: Arc<RefIndex>,
    pub docs: Arc<Docs>,
    pub units: Arc<crate::units::Units>,
    rules: Arc<[Option<usize>]>,
}
impl Index {
    fn rules(repo: &Repo) -> Arc<[Option<usize>]> {
        let rules = &repo.settings.config.taxonomy.rules;
        repo.files
            .iter()
            .map(|f| {
                let scope = crate::api::Scope::of(f.kind)?;
                rules
                    .iter()
                    .position(|r| r.scope == scope && r.glob.is_match(&f.path))
            })
            .collect()
    }
    pub(crate) fn rule(&self, f: &crate::scan::FileEntry) -> Option<&str> {
        self.rules[f.ordinal].map(|n| {
            self.repo.settings.config.taxonomy.rules[n]
                .category
                .as_str()
        })
    }
    /// Publish a new taxonomy without walking, decoding or re-indexing any source file.
    pub fn with_taxonomy(&self, taxonomy: crate::config::TaxonomyConfig) -> Self {
        let same = taxonomy.same_matchers(&self.repo.settings.config.taxonomy);
        let repo = Arc::new(self.repo.with_taxonomy(taxonomy));
        let rules = if same {
            self.rules.clone()
        } else {
            Self::rules(&repo)
        };
        Self {
            repo,
            rules,
            refs: self.refs.clone(),
            docs: self.docs.clone(),
            units: self.units.clone(),
        }
    }
    pub fn build(root: PathBuf, cfg: Settings) -> Result<Self> {
        Self::build_with_previous(root, cfg, None)
    }
    pub fn build_with_previous(
        root: PathBuf,
        cfg: Settings,
        previous: Option<&Index>,
    ) -> Result<Self> {
        let mut repo = Repo::scan(root, cfg)?;
        let docs = Docs::scan_with(&repo, previous.filter(|old| old.repo.root == repo.root))?;
        let units = crate::units::Units::scan(&mut repo, &docs);
        let repo = Arc::new(repo);
        let refs = Arc::new(RefIndex::scan_with(&repo, |p| docs.source(p))?);
        let rules = Self::rules(&repo);
        Ok(Self {
            repo,
            refs,
            docs: Arc::new(docs),
            units: Arc::new(units),
            rules,
        })
    }
}
