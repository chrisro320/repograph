use super::Edit;
use crate::{
    api::*,
    config::Config,
    error::{invalid, missing},
    paths::normalize,
    scan::Repo,
};
use anyhow::Result;
use std::time::SystemTime;

fn human<T: PartialEq + Clone>(
    patch: &Change<Option<T>>,
    value: &mut Option<T>,
    source: &mut Option<CatalogSource>,
) -> bool {
    let Change::Set(v) = patch else {
        return false;
    };
    let changed = patch.apply(value);
    changed | Change::Set(v.as_ref().map(|_| CatalogSource::Human)).apply(source)
}
pub(super) fn validate_asset(c: &Config, patch: &AssetMetaPatch) -> Result<()> {
    if let Change::Set(id) = &patch.category {
        c.taxonomy.check_category(Scope::Assets, id.as_deref())?;
    }
    for (id, value) in &patch.fields {
        let f = c
            .review
            .fields
            .iter()
            .find(|f| f.id == *id)
            .ok_or_else(|| invalid(crate::tr!("catalog.field_missing", id = id)))?;
        if !matches!(
            (value, f.ty),
            (None, _)
                | (Some(FieldValue::Bool(_)), FieldType::Bool)
                | (Some(FieldValue::Text(_)), FieldType::Text)
        ) {
            return Err(invalid(crate::tr!("catalog.field_type", id = id, expected = f.ty)));
        }
    }
    Ok(())
}
pub(super) fn apply_asset(m: &mut AssetMeta, p: &AssetMetaPatch) -> bool {
    let mut changed = human(&p.category, &mut m.category, &mut m.category_source);
    changed |= p.tags.apply(&mut m.tags);
    changed |= p.cleanup.apply(&mut m.cleanup);
    changed |= p.review_note.apply(&mut m.review_note);
    changed |= p.provenance.apply(&mut m.provenance);
    for (id, value) in &p.fields {
        match value {
            None => changed |= m.fields.remove(id).is_some(),
            Some(v) if m.fields.get(id) != Some(v) => {
                m.fields.insert(id.clone(), v.clone());
                changed = true;
            }
            _ => (),
        }
    }
    if (!matches!(p.category, Change::Keep) || !matches!(p.tags, Change::Keep))
        && m.suggestion.as_ref().is_some_and(|s| {
            (s.category.is_none() || s.category == m.category)
                && (s.tags.is_empty() || s.tags == m.tags)
        })
    {
        m.suggestion = None;
        changed = true;
    }
    changed
}
impl CatalogFile {
    pub fn patch_doc(
        &mut self,
        repo: &Repo,
        path: &str,
        p: &DocMetaPatch,
    ) -> Result<Edit<&DocMeta>> {
        let path = normalize(path)?;
        if !repo.file(&path).is_some_and(|f| f.kind == FileKind::Doc)
            || !repo.disk(&path)?.is_file()
        {
            return Err(missing(path.as_ref()));
        }
        if let Change::Set(id) = &p.category {
            repo.settings
                .config
                .taxonomy
                .check_category(Scope::Docs, id.as_deref())?;
        }
        let mut tracked_target = false;
        if let Change::Set(Some(target)) = &p.replaced_by {
            if !repo.file(target).is_some_and(|f| f.kind == FileKind::Doc) || !repo.disk(target)?.is_file() {
                return Err(missing(target));
            }
            let mut next = Some(target.as_str());
            let mut visited = std::collections::HashSet::from([path.as_ref()]);
            while let Some(p) = next {
                if !visited.insert(p) {
                    return Err(invalid(crate::tr!("catalog.replacement_cycle")));
                }
                next = self.docs.get(p).and_then(|m| m.replaced_by.as_deref());
            }
            if self.docs.get(target).is_none_or(|m| m.sha256.is_none()) {
                let hash = repo.live_hash(target)?;
                self.docs.entry(target.clone()).or_default().sha256 = Some(hash);
                tracked_target = true;
            }
        }
        if matches!(
            (&p.category, &p.maturity, &p.note, &p.replaced_by, &p.drift_ack),
            (Change::Keep, Change::Keep, Change::Keep, Change::Keep, Change::Keep)
        ) {
            static EMPTY: std::sync::LazyLock<DocMeta> = std::sync::LazyLock::new(DocMeta::default);
            return Ok(Edit {
                item: self.docs.get(path.as_ref()).unwrap_or(&EMPTY),
                changed: false,
            });
        }
        let file = repo.file(&path).expect("validated doc");
        let m = self.docs.entry(path.into_owned()).or_default();
        let mut changed = m.updated_at.is_empty() || tracked_target;
        changed |= human(&p.category, &mut m.category, &mut m.category_source);
        changed |= human(&p.maturity, &mut m.maturity, &mut m.maturity_source);
        changed |= p.note.apply(&mut m.note);
        changed |= p.replaced_by.apply(&mut m.replaced_by);
        changed |= p.drift_ack.apply(&mut m.drift_ack);
        if (!matches!(p.category, Change::Keep) || !matches!(p.maturity, Change::Keep))
            && m.suggestion.as_ref().is_some_and(|s| {
                (s.category.is_none() || s.category == m.category)
                    && (s.maturity.is_none() || s.maturity == m.maturity)
            })
        {
            m.suggestion = None;
            m.second_opinion = None;
            changed = true;
        }
        if changed {
            m.sha256 = Some(repo.live_hash(&file.path)?);
            if m.second_opinion.as_ref().is_some_and(|o| !o.matches(m.suggestion.as_ref(), m.sha256)) { m.second_opinion = None; }
            m.updated_at = timestamp(SystemTime::now());
        }
        Ok(Edit { item: m, changed })
    }
}
