use crate::{api::*, index::Index, paths::name};
use anyhow::Result;
use std::collections::BTreeMap;
fn histogram(keys: &[&'static str]) -> BTreeMap<&'static str, usize> {
    keys.iter().map(|&k| (k, 0)).collect()
}
pub fn build<'a>(
    i: &'a Index,
    h: &'a Hygiene,
    c: &CatalogFile,
    git: Option<GitSummary>,
) -> Result<Overview<'a>> {
    let repo = &i.repo;
    let cfg = &repo.settings.config;
    let kinds = [
        "image", "model", "video", "audio", "doc", "code", "data", "other",
    ];
    let mut totals = Totals {
        files: repo.files.len(),
        bytes: repo.dirs[""].bytes,
        kinds: histogram(&kinds),
    };
    let mut zones: Vec<_> = cfg
        .zones
        .iter()
        .enumerate()
        .map(|(n, (id, z))| ZoneSummary {
            id,
            label: &z.label,
            role: z.role,
            agent_policy: z.agent_policy,
            description: &z.description,
            paths: &z.paths,
            inferred: n >= repo.configured_zones,
            files: 0,
            bytes: 0,
            kinds: histogram(&kinds),
            review_todo: 0,
        })
        .collect();
    let unzoned = zones.len();
    zones.push(ZoneSummary {
        id: "_unzoned",
        label: "Unzoned",
        role: ZoneRole::Experiment,
        agent_policy: AgentPolicy::ReadOnDemand,
        description: "Files outside configured zones",
        paths: &[],
        inferred: false,
        files: 0,
        bytes: 0,
        kinds: histogram(&kinds),
        review_todo: 0,
    });
    let mut statuses = histogram(&[
        "planned",
        "draft",
        "in_review",
        "approved",
        "rejected",
        "archived",
        "unreviewed",
    ]);
    for f in &repo.files {
        let z = &mut zones[f.zone.unwrap_or(unzoned)];
        z.files += 1;
        z.bytes += f.size;
        *z.kinds.get_mut(f.kind.as_str()).unwrap() += 1;
        *totals.kinds.get_mut(f.kind.as_str()).unwrap() += 1;
        if f.kind.media() {
            let s = c
                .assets
                .get(f.path.as_ref())
                .map_or("unreviewed", |a| a.effective_status(|| repo.hash(f)).as_str());
            *statuses.get_mut(s).unwrap() += 1;
            z.review_todo += usize::from(s == "in_review");
        }
    }
    let mut fulfilled = 0;
    for p in &c.planned {
        *statuses.get_mut(p.status.as_str()).unwrap() += 1;
        fulfilled += usize::from(crate::catalog::fulfilled(
            &repo.root,
            &cfg.scan,
            &p.target_path,
        )?);
        zones[cfg.owner(&p.target_path).map_or(unzoned, |(z, _)| z)].review_todo += 1;
    }
    if zones[unzoned].files == 0 && zones[unzoned].review_todo == 0 {
        zones.pop();
    }
    let key_docs = cfg
        .project
        .key_docs
        .iter()
        .map(|p| KeyDoc {
            path: p,
            title: i.docs.title(p).unwrap_or_else(|| name(p)),
            exists: repo.file(p).is_some(),
        })
        .collect();
    let ready = h.state == JobState::Ready;
    Ok(Overview {
        project: ProjectView {
            name: &cfg.project.name,
            description: &cfg.project.description,
            key_docs,
        },
        totals,
        zones,
        git,
        catalog: CatalogSummary {
            planned: c.planned.len(),
            planned_fulfilled: fulfilled,
            by_status: statuses,
        },
        health: Health {
            hygiene_state: h.state,
            broken_refs: h.broken.iter().filter(|r| !r.source_noise).count(),
            duplicate_groups: ready.then(|| h.duplicates.len()),
            duplicate_wasted_bytes: ready.then_some(h.duplicate_wasted_bytes),
            orphan_assets: h.orphans.iter().filter(|o| !o.noise).count(),
            naming_violations: h.naming.len(),
            format_mismatches: h.format_mismatches.iter().filter(|m| !m.noise).count(),
            bloat: &h.hotspots[..h.hotspots.len().min(3)],
        },
    })
}
