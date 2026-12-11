use super::{ModuleGraph, Suggestion};
use crate::plugins::{ExtractorOutput, Manifest, Registry};
use anyhow::Result;
use std::{
    collections::{BTreeSet, HashSet},
    path::PathBuf,
};

impl ModuleGraph {
    pub fn cover(
        &mut self,
        registry: &Registry,
        bundled: &[(PathBuf, Manifest)],
        pending: impl Fn(&str, &str) -> bool,
    ) -> Result<()> {
        let mut enabled = BTreeSet::new();
        let mut installed = HashSet::new();
        let mut candidates = Vec::new();
        let mut running = false;
        registry.visit_packages(|m, revision, on| {
            installed.insert(m.id.clone());
            if let Some(s) = m.extractor.as_ref().filter(|s| s.outputs.contains(&ExtractorOutput::Refs)) {
                if on {
                    let extensions = s.extensions.iter().map(|ext| ext.to_ascii_lowercase());
                    running |= extensions.clone().any(|ext| self.code_extensions.contains_key(&ext))
                        && pending(&m.id, &revision.to_string());
                    enabled.extend(extensions);
                } else {
                    candidates.push((m.id.clone(), m.name.clone(), s.extensions.clone(), true));
                }
            }
        })?;
        for (_, m) in registry.installable_bundles(bundled) {
            if !installed.contains(&m.id)
                && let Some(s) = m.extractor.as_ref().filter(|s| s.outputs.contains(&ExtractorOutput::Refs))
            {
                candidates.push((m.id.clone(), m.name.clone(), s.extensions.clone(), false));
            }
        }
        self.coverage.covered = enabled.iter().filter_map(|ext| self.code_extensions.get(ext)).sum();
        self.coverage.pending = running;
        self.coverage.suggest = candidates
            .into_iter()
            .filter_map(|(plugin_id, name, extensions, installed)| {
                let files = extensions
                    .into_iter()
                    .map(|ext| ext.to_ascii_lowercase())
                    .collect::<BTreeSet<_>>()
                    .iter()
                    .filter(|ext| !enabled.contains(*ext))
                    .filter_map(|ext| self.code_extensions.get(ext))
                    .sum();
                (files > 0).then(|| Suggestion { plugin_id, name: name.to_string(), files, installed })
            })
            .min_by(|a, b| {
                (std::cmp::Reverse(a.files), !a.installed, &a.plugin_id).cmp(&(
                    std::cmp::Reverse(b.files),
                    !b.installed,
                    &b.plugin_id,
                ))
            });
        Ok(())
    }
}
