use crate::{access::checked, api::*, config::ScanRules, paths::normalize};
use anyhow::{Result, ensure};
use std::{path::Path, time::SystemTime};
pub fn fulfilled(root: &Path, rules: &ScanRules, path: &str) -> Result<bool> {
    let path = match checked(root, rules, path) {
        Ok(p) => p,
        Err(e)
            if matches!(
                e.downcast_ref::<crate::error::DomainError>(),
                Some(
                    crate::error::DomainError::BadPath(_) | crate::error::DomainError::Excluded(_)
                )
            ) =>
        {
            return Ok(false);
        }
        Err(e) => return Err(e),
    };
    match std::fs::metadata(path) {
        Ok(m) => Ok(m.is_file()),
        Err(e)
            if matches!(
                e.kind(),
                std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
            ) =>
        {
            Ok(false)
        }
        Err(e) => Err(e.into()),
    }
}
fn title(t: &str) -> Result<()> {
    if t.trim().is_empty() {
        Err(crate::error::invalid("planned title is empty"))
    } else {
        Ok(())
    }
}
fn target(root: &Path, rules: &ScanRules, p: &str) -> Result<String> {
    let p = normalize(p)?;
    if p.is_empty() || checked(root, rules, &p)?.is_dir() {
        return Err(crate::error::invalid("target must be a file path"));
    }
    Ok(p.into_owned())
}
impl CatalogFile {
    pub fn listing(
        &self,
        root: &Path,
        rules: &ScanRules,
        status: Option<AssetStatus>,
    ) -> Result<CatalogListing<'_>> {
        let include = |s| status.is_none_or(|wanted| wanted == s);
        let planned = self
            .planned
            .iter()
            .filter(|p| include(p.status))
            .map(|p| {
                Ok(PlannedItem {
                    entry: p,
                    fulfilled: fulfilled(root, rules, &p.target_path)?,
                })
            })
            .collect::<Result<_>>()?;
        Ok(CatalogListing {
            version: self.version,
            planned,
            assets: self
                .assets
                .iter()
                .filter(|(_, v)| include(v.status))
                .map(|(p, v)| (p.as_str(), v))
                .collect(),
        })
    }
    pub fn add(
        &mut self,
        root: &Path,
        rules: &ScanRules,
        input: PlannedInput,
    ) -> Result<&PlannedEntry> {
        title(&input.title)?;
        let target_path = target(root, rules, &input.target_path)?;
        let id = loop {
            let id = format!("pl-{}", hex::encode(&uuid::Uuid::new_v4().as_bytes()[..4]));
            if !self.planned.iter().any(|p| p.id == id) {
                break id;
            }
        };
        let now = timestamp(SystemTime::now());
        self.planned.push(PlannedEntry {
            id,
            title: input.title,
            category: input.category,
            target_path,
            used_in_hint: input.used_in_hint,
            prompt_brief: input.prompt_brief,
            priority: input.priority,
            status: AssetStatus::Planned,
            note: input.note,
            created_at: now.clone(),
            updated_at: now,
        });
        Ok(self.planned.last().expect("inserted planned item"))
    }
    pub fn patch_planned(
        &mut self,
        root: &Path,
        rules: &ScanRules,
        id: &str,
        patch: PlannedPatch,
    ) -> Result<&PlannedEntry> {
        let entry = self
            .planned
            .iter_mut()
            .find(|p| p.id == id)
            .ok_or_else(|| crate::error::missing(id))?;
        if let Change::Set(t) = patch.title {
            title(&t)?;
            entry.title = t;
        }
        if let Change::Set(p) = patch.target_path {
            entry.target_path = target(root, rules, &p)?;
        }
        patch.category.apply(&mut entry.category);
        patch.used_in_hint.apply(&mut entry.used_in_hint);
        patch.prompt_brief.apply(&mut entry.prompt_brief);
        patch.priority.apply(&mut entry.priority);
        patch.status.apply(&mut entry.status);
        patch.note.apply(&mut entry.note);
        entry.updated_at = timestamp(SystemTime::now());
        Ok(entry)
    }
    pub fn remove_planned(&mut self, id: &str) -> Result<()> {
        let pos = self
            .planned
            .iter()
            .position(|p| p.id == id)
            .ok_or_else(|| crate::error::missing(id))?;
        self.planned.remove(pos);
        Ok(())
    }
    pub fn patch_asset(
        &mut self,
        root: &Path,
        rules: &ScanRules,
        path: &str,
        patch: AssetMetaPatch,
    ) -> Result<&AssetMeta> {
        let p = normalize(path)?;
        if !FileKind::of(&p).media() || !checked(root, rules, &p)?.is_file() {
            return Err(crate::error::missing(path));
        }
        let m = self.assets.entry(p.into_owned()).or_default();
        patch.status.apply(&mut m.status);
        patch.category.apply(&mut m.category);
        patch.cleanup.apply(&mut m.cleanup);
        patch.review_note.apply(&mut m.review_note);
        patch.tags.apply(&mut m.tags);
        patch.provenance.apply(&mut m.provenance);
        m.updated_at = timestamp(SystemTime::now());
        Ok(m)
    }
    pub fn set_status(
        &mut self,
        root: &Path,
        rules: &ScanRules,
        target: &str,
        status: AssetStatus,
        note: Option<String>,
    ) -> Result<()> {
        let now = timestamp(SystemTime::now());
        if let Some(p) = self.planned.iter_mut().find(|p| p.id == target) {
            p.updated_at = now;
            p.status = status;
            if let Some(note) = note {
                p.note = note;
            }
        } else {
            let path = normalize(target)?;
            ensure!(
                checked(root, rules, &path)?.is_file() && FileKind::of(&path).media(),
                crate::error::missing(format!("not a media file or planned id: {target}"))
            );
            let asset = self.assets.entry(path.into_owned()).or_default();
            asset.updated_at = now;
            asset.status = status;
            if let Some(note) = note {
                asset.review_note = note;
            }
        }
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unavailable_planned_targets_are_unfulfilled() {
        let d = tempfile::tempdir().unwrap();
        for path in ["node_modules/a", "../outside", "no-yet/a"] {
            assert!(!fulfilled(d.path(), &ScanRules::default(), path).unwrap());
        }
        std::fs::write(d.path().join("a"), "a").unwrap();
        assert!(!fulfilled(d.path(), &ScanRules::default(), "a/unavailable").unwrap());
        assert!(fulfilled(d.path(), &ScanRules::default(), "a").unwrap());
    }
}
