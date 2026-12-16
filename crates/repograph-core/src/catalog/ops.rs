use super::Edit;
use crate::{
    access::checked,
    api::*,
    config::{Config, ScanRules},
    paths::normalize,
};
use anyhow::Result;
use std::{borrow::Cow, collections::btree_map::Entry, path::Path, time::SystemTime};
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
        Err(crate::error::invalid_field("title", crate::tr!("catalog.planned_title")))
    } else {
        Ok(())
    }
}
fn target<'a>(root: &Path, rules: &ScanRules, p: &'a str) -> Result<Cow<'a, str>> {
    let p = normalize(p)?;
    if p.is_empty() {
        return Err(crate::error::invalid_field("target_path", crate::tr!("catalog.planned_target")));
    }
    let path = checked(root, rules, &p).map_err(|error| {
        if matches!(error.downcast_ref::<crate::error::DomainError>(), Some(crate::error::DomainError::Excluded(_))) {
            crate::error::invalid_field("target_path", error.to_string())
        } else {
            error
        }
    })?;
    if path.is_dir() {
        return Err(crate::error::invalid_field("target_path", crate::tr!("catalog.planned_target")));
    }
    Ok(p)
}
fn set_asset_status(
    m: &mut AssetMeta,
    status: AssetStatus,
    hash: crate::scan::ContentHash,
    other_change: bool,
) -> Result<bool> {
    if status == AssetStatus::Planned {
        return Err(crate::error::invalid(
            crate::tr!("catalog.planned_status_reserved"),
        ));
    }
    let changed = other_change
        || m.status != EffectiveStatus::Status(status)
        || m.sha256 != Some(hash)
        || m.status_sha256
            .map_or(status == AssetStatus::Approved, |saved| saved != hash);
    if changed {
        m.status = EffectiveStatus::Status(status);
        m.sha256 = Some(hash);
        m.status_sha256 = Some(hash);
    }
    Ok(changed)
}
impl CatalogFile {
    pub fn listing(
        &mut self,
        root: &Path,
        rules: &ScanRules,
        status: Option<AssetStatus>,
    ) -> Result<CatalogListing<'_>> {
        for (path, m) in &mut self.assets {
            if (m.status == EffectiveStatus::Status(AssetStatus::Approved)
                && m.status_sha256.is_some())
                || m.second_opinion.is_some() || m.suggestion.as_ref().is_some_and(|s| s.sha256.is_some())
            {
                let hash = crate::scan::ContentHash::live(root, rules, path, None).ok();
                m.status = m.effective_status(|| hash);
                if m.second_opinion.as_ref().is_some_and(|o| !o.matches(m.suggestion.as_ref(), hash)) { m.second_opinion = None; }
                if m.suggestion.as_ref().is_some_and(|s| !s.current(hash)) {
                    m.suggestion = None;
                }
            }
        }
        if status.is_none() {
            for (path, m) in &mut self.docs {
                if m.second_opinion.is_none() && m.suggestion.as_ref().is_none_or(|s| s.sha256.is_none()) { continue; }
                let hash = crate::scan::ContentHash::live(root, rules, path, None).ok();
                if m.second_opinion.as_ref().is_some_and(|o| !o.matches(m.suggestion.as_ref(), hash)) { m.second_opinion = None; }
                if m.suggestion.as_ref().is_some_and(|s| !s.current(hash)) {
                    m.suggestion = None;
                }
            }
        }
        let include = |s: &str| status.is_none_or(|wanted| wanted.as_str() == s);
        let planned = self
            .planned
            .iter()
            .filter(|p| include(p.status.as_str()))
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
            sets: &self.sets,
            assets: self
                .assets
                .iter()
                .filter(|(_, v)| include(v.status.as_str()))
                .map(|(p, v)| (p.as_str(), v))
                .collect(),
            docs: if status.is_none() {
                &self.docs
            } else {
                static EMPTY: std::collections::BTreeMap<String, DocMeta> =
                    std::collections::BTreeMap::new();
                &EMPTY
            },
        })
    }
    pub fn add(
        &mut self,
        root: &Path,
        config: &Config,
        input: PlannedInput,
    ) -> Result<&PlannedEntry> {
        title(&input.title)?;
        config
            .taxonomy
            .check_category(Scope::Assets, input.category.as_deref())?;
        let target_path = target(root, &config.scan, &input.target_path)?.into_owned();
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
        config: &Config,
        id: &str,
        patch: &PlannedPatch,
    ) -> Result<Edit<&PlannedEntry>> {
        let entry = self
            .planned
            .iter_mut()
            .find(|p| p.id == id)
            .ok_or_else(|| crate::error::missing(id))?;
        if let Change::Set(id) = &patch.category {
            config
                .taxonomy
                .check_category(Scope::Assets, id.as_deref())?;
        }
        if let Change::Set(t) = &patch.title {
            title(t)?;
        }
        let mut changed = false;
        if let Change::Set(p) = &patch.target_path {
            let p = target(root, &config.scan, p)?;
            if p != entry.target_path {
                entry.target_path = p.into_owned();
                changed = true;
            }
        }
        changed |= patch.title.apply(&mut entry.title);
        changed |= patch.category.apply(&mut entry.category);
        changed |= patch.used_in_hint.apply(&mut entry.used_in_hint);
        changed |= patch.prompt_brief.apply(&mut entry.prompt_brief);
        changed |= patch.priority.apply(&mut entry.priority);
        changed |= patch.status.apply(&mut entry.status);
        changed |= patch.note.apply(&mut entry.note);
        if changed {
            entry.updated_at = timestamp(SystemTime::now());
        }
        Ok(Edit {
            item: entry,
            changed,
        })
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
    pub(super) fn asset_entry(
        &mut self,
        root: &Path,
        rules: &ScanRules,
        path: &str,
    ) -> Result<(&mut AssetMeta, bool)> {
        let p = normalize(path)?;
        if !FileKind::of(&p).media() || !checked(root, rules, &p)?.is_file() {
            return Err(crate::error::missing(path));
        }
        Ok(self.asset_record(p.into_owned()))
    }
    fn asset_record(&mut self, path: String) -> (&mut AssetMeta, bool) {
        match self.assets.entry(path) {
            Entry::Occupied(e) => (e.into_mut(), false),
            Entry::Vacant(e) => (e.insert(AssetMeta::default()), true),
        }
    }
    pub(crate) fn patch_asset(
        &mut self,
        repo: &crate::scan::Repo,
        path: &str,
        patch: &AssetMetaPatch,
    ) -> Result<Edit<&AssetMeta>> {
        let cfg = &repo.settings.config;
        super::metadata::validate_asset(cfg, patch)?;
        let (m, created) = if repo.file(path).is_some_and(|f| f.is_linked()) {
            repo.open_media(path)?;
            self.asset_record(path.to_owned())
        } else {
            self.asset_entry(&repo.root, &cfg.scan, path)?
        };
        let mut changed = super::metadata::apply_asset(m, patch);
        match patch.status {
            Change::Set(s) => changed = set_asset_status(m, s, repo.live_hash(path)?, changed)?,
            Change::Keep if created || changed => m.sha256 = Some(repo.live_hash(path)?),
            Change::Keep => (),
        }
        if changed && !created {
            m.updated_at = timestamp(SystemTime::now());
        }
        Ok(Edit {
            item: m,
            changed: created || changed,
        })
    }
    pub fn set_status(
        &mut self,
        root: &Path,
        rules: &ScanRules,
        target: &str,
        status: AssetStatus,
        note: &Change<String>,
    ) -> Result<Edit<()>> {
        let (changed, stamp, created) =
            if let Some(p) = self.planned.iter_mut().find(|p| p.id == target) {
                let changed = Change::Set(status).apply(&mut p.status) | note.apply(&mut p.note);
                (changed, &mut p.updated_at, false)
            } else {
                let (m, created) = self.asset_entry(root, rules, target)?;
                let hash = crate::scan::ContentHash::live(root, rules, target, None)?;
                let noted = note.apply(&mut m.review_note);
                (
                    set_asset_status(m, status, hash, noted)?,
                    &mut m.updated_at,
                    created,
                )
            };
        if changed && !created {
            *stamp = timestamp(SystemTime::now());
        }
        Ok(Edit {
            item: (),
            changed: created || changed,
        })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn planned_validation_identifies_the_invalid_field() {
        let error = title(" ").unwrap_err();
        assert!(matches!(error.downcast_ref::<crate::error::DomainError>(), Some(crate::error::DomainError::InvalidField { field: "title", .. })));
        let dir = tempfile::tempdir().unwrap();
        let error = target(dir.path(), &ScanRules::default(), "").unwrap_err();
        assert!(matches!(error.downcast_ref::<crate::error::DomainError>(), Some(crate::error::DomainError::InvalidField { field: "target_path", .. })));
        let error = target(dir.path(), &ScanRules::default(), ".git/config").unwrap_err();
        assert!(matches!(error.downcast_ref::<crate::error::DomainError>(), Some(crate::error::DomainError::InvalidField { field: "target_path", .. })));
    }

    #[test]
    fn planned_validation_text_is_available_in_each_locale() {
        use crate::i18n::{Locale, text_in};
        assert_eq!(text_in(Locale::ZhTw, "catalog.planned_title", &[]), "請填寫需求標題。");
        assert_eq!(text_in(Locale::ZhCn, "catalog.planned_title", &[]), "请填写需求标题。");
        assert_eq!(text_in(Locale::En, "catalog.planned_title", &[]), "Enter a title.");
    }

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
