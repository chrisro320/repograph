use crate::{api::{AssetStatus, CatalogFile, EffectiveStatus, FileKind, GitFileState}, cleanup::{protection::{active, protected_role}, sidecars}, index::Index, scan::{DirInfo, FileEntry, IgnoreRules, Repo}};
use anyhow::Result;
use serde::Serialize;
use std::{collections::{BTreeMap, HashMap}, time::Instant};

#[derive(Default, Serialize)]
pub struct Metric {
    pub count: usize,
    pub examples: Vec<String>,
}
impl Metric {
    pub(crate) fn add(&mut self, path: &str, n: usize) {
        self.count += n;
        if n > 0 && self.examples.len() < 3 && !self.examples.iter().any(|p| p == path) { self.examples.push(path.to_owned()); }
    }
}

#[derive(Default, Serialize)]
pub struct PackImpact {
    pub zone_changed: Metric,
    pub kind_changed: Metric,
    pub cover_priority_changed: Metric,
    pub set_keys_changed: Metric,
    pub set_roles_changed: Metric,
    pub broken_refs_resolved: Metric,
    pub units_added: Metric,
    pub sidecar_pairs_added: Metric,
    pub family_pairs_added: Metric,
    pub newly_protected: Metric,
    pub newly_excluded: Metric,
}
impl PackImpact {
    pub fn score(&self) -> usize {
        self.zone_changed.count + self.kind_changed.count + self.cover_priority_changed.count + self.set_keys_changed.count + self.set_roles_changed.count + self.broken_refs_resolved.count + self.units_added.count + self.sidecar_pairs_added.count + self.family_pairs_added.count + self.newly_protected.count + self.newly_excluded.count
    }
}

fn families(before: &Repo, after: &Repo, deadline: Instant, metric: &mut Metric) -> Option<()> {
    for rule in &after.settings.config.families {
        let old = before.settings.config.families.iter().find(|r| r.id == rule.id);
        if old.is_some_and(|r| r.pattern.0.as_str() == rule.pattern.0.as_str()) { continue; }
        let mut groups = HashMap::<&str, usize>::new();
        let mut overlap = HashMap::<(&str, &str), usize>::new();
        for f in &before.files {
            if Instant::now() >= deadline { return None; }
            if f.private_key || after.settings.is_metadata(&f.path) || !after.visible(f) { continue; }
            let Some(k) = rule.key(&f.path) else { continue; };
            let total = groups.entry(k).or_default();
            let mut added = *total;
            if let Some(previous) = old.and_then(|r| r.key(&f.path)) {
                let same = overlap.entry((k, previous)).or_default();
                added -= *same;
                *same += 1;
            }
            metric.add(&f.path, added);
            *total += 1;
        }
    }
    Some(())
}

impl Index {
    pub fn pack_impact(&self, name: &str, catalog: &CatalogFile, deadline: Instant) -> Result<Option<PackImpact>> {
        if Instant::now() >= deadline { return Ok(None); }
        let settings = self.repo.settings.preview_pack(&self.repo.root, name)?;
        Ok(self.estimate(self.repo.with_settings(settings), catalog, deadline))
    }

    fn estimate(&self, mut next: Repo, catalog: &CatalogFile, deadline: Instant) -> Option<PackImpact> {
        let before = &self.repo;
        let mut impact = PackImpact::default();
        let mut compositions = BTreeMap::<&str, DirInfo>::new();
        let includes = IgnoreRules::new(&next.root, &next.settings.config);
        let mut omitted = Vec::with_capacity(before.files.len());
        let scan = &next.settings.config.scan;
        for (path, d) in &before.dirs {
            if Instant::now() >= deadline { return None; }
            if !path.is_empty() && !path.contains('/') && !scan.excluded(path) {
                compositions.insert(path, DirInfo { ignored: d.ignored, included: includes.included(path, false), ..Default::default() });
            }
        }
        for f in &before.files {
            if Instant::now() >= deadline { return None; }
            let included = f.git_ignored && includes.included(&f.path, false);
            let skip = scan.excluded(&f.path) || (scan.gitignore && f.git_ignored && !included);
            omitted.push(skip);
            if skip { impact.newly_excluded.add(&f.path, 1); continue; }
            let k = next.settings.config.kind_override(&f.path).unwrap_or(f.kind);
            if k != f.kind { impact.kind_changed.add(&f.path, 1); }
            if let Some((top, _)) = f.path.split_once('/') {
                let d = compositions.get_mut(top).expect("included ancestor directory");
                d.files += 1;
                if included { d.included = true; d.ignored = false; }
                d.tracked |= f.git == Some(GitFileState::Tracked);
                d.code += usize::from(k == FileKind::Code);
                d.docs += usize::from(k == FileKind::Doc);
                d.data += usize::from(k == FileKind::Data);
                d.media += usize::from(k.media());
            }
        }
        next.settings.config.infer_zones(before.files.iter().take_while(|_| Instant::now() < deadline).filter(|f| !omitted[f.ordinal]).map(|f| f.path.as_ref()),
            compositions.iter().take_while(|_| Instant::now() < deadline).map(|(p,d)| (*p,d)), |p| before.file(p).is_some_and(|f| !omitted[f.ordinal]));
        next.omitted = Some(omitted);
        let after = &next.settings.config;
        let current = &before.settings.config;
        let covers_changed = current.covers != after.covers;
        let sets_changed = current.sets != after.sets;
        let owners = sets_changed.then(|| crate::sets::ownership(catalog));
        let sidecars_changed = before.settings.config.cleanup.sidecars != after.cleanup.sidecars;
        let before_zone = |f: &FileEntry| before.zone(f.zone).map(|(id, z)| (id, z.role));
        let mut zones = Vec::with_capacity(next.files.len());
        for f in &next.files {
            if Instant::now() >= deadline { return None; }
            zones.push(after.owner(&f.path).map(|(i,_)| i));
        }
        let hard = crate::refs::impact::compare(self, &next, &zones, deadline, &mut impact.broken_refs_resolved)?;
        let old_protected = |f: &FileEntry| before_zone(f).is_some_and(|(_,r)| protected_role(r)) || self.refs.hard(&f.path) > 0;
        let new_protected = |f: &FileEntry| hard[f.ordinal] || next.zone(zones[f.ordinal]).is_some_and(|(_,z)| protected_role(z.role));
        for f in &before.files {
            if Instant::now() >= deadline { return None; }
            if !next.visible(f) { continue; }
            let new_zone = zones[f.ordinal];
            let new_kind = after.kind_override(&f.path).unwrap_or(f.kind);
            let mut priority_changed = covers_changed && new_kind == FileKind::Image && crate::overview::CoverCandidate::is_raster(f)
                && current.covers.penalties(&f.path) != after.covers.penalties(&f.path);
            if let Some(owners) = &owners && f.kind.media() && new_kind.media() {
                let owner = owners.get(f.path.as_ref());
                let stored = owner.and_then(|s| s.roles.get(f.path.as_ref())).map(String::as_str);
                let (old_role, old_rank) = crate::sets::role(&current.sets, stored, &f.path, f.kind);
                let (new_role, new_rank) = crate::sets::role(&after.sets, stored, &f.path, new_kind);
                if old_role != new_role { impact.set_roles_changed.add(&f.path, 1); }
                priority_changed |= owner.is_some() && old_rank != new_rank;
                if owner.is_none() && !f.noise && crate::sets::grouping_key_changes(&current.sets, &after.sets, &f.path) {
                    impact.set_keys_changed.add(&f.path, 1);
                }
            }
            if priority_changed { impact.cover_priority_changed.add(&f.path, 1); }
            let current = before_zone(f);
            let proposed = next.zone(new_zone).map(|(id,z)| (id,z.role));
            if proposed != current { impact.zone_changed.add(&f.path, 1); }
            if !f.noise && (next.settings.noise(&f.path, false, new_zone) || f.git_ignored && !includes.included(&f.path, false)) { impact.newly_excluded.add(&f.path, 1); }
            if sidecars_changed {
                let mut seen = Vec::new();
                for side in sidecars::indexed(&next, &f.path).filter(|s| next.visible(s)) {
                    if !seen.contains(&side.ordinal) && !sidecars::indexed(before, &f.path).any(|s| s.ordinal == side.ordinal) {
                        impact.sidecar_pairs_added.add(&side.path, 1);
                        seen.push(side.ordinal);
                    }
                }
            }
            let meta = catalog.assets.get(f.path.as_ref());
            let reviewed = |cfg: &crate::config::Config| meta.is_some_and(|m| cfg.review.fields.iter().any(|field| field.protects && m.fields.get(&field.id).is_some_and(active)));
            if !old_protected(f) && !reviewed(&before.settings.config) && !sidecars::indexed(before, &f.path).any(old_protected)
                && !meta.is_some_and(|m| m.effective_status(|| f.sha256.get().copied()) == EffectiveStatus::Status(AssetStatus::Approved))
                && (new_protected(f) || reviewed(after) || sidecars::indexed(&next, &f.path).any(|s| next.visible(s) && new_protected(s))) {
                impact.newly_protected.add(&f.path, 1);
            }
        }
        if !after.units.is_empty() {
            for dir in next.dirs.keys() {
                if Instant::now() >= deadline { return None; }
                if let Some((_, ty, path, f)) = crate::units::entry(&next, dir) && self.units.owner(f).is_none_or(|u| u.id != dir.as_ref() || u.ty != ty.id) {
                    impact.units_added.add(&path, 1);
                }
            }
        }
        families(before, &next, deadline, &mut impact.family_pairs_added)?;
        (Instant::now() < deadline).then_some(impact)
    }
}
