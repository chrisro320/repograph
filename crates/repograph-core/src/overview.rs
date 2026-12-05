use crate::{
    api::*,
    index::{CoverScore, Index},
    kinds::extension,
    paths::{name, parent, parents},
    scan::{FileEntry, Repo},
};
use anyhow::Result;
use std::{
    cmp::Reverse,
    collections::{BTreeMap, HashMap, HashSet},
    sync::Arc,
};

const TECHNICAL_MAP_TOKENS: &[&str] = &[
    "mask", "alpha", "normal", "rough", "roughness", "metallic", "metalness", "height", "depth",
    "ao", "orm", "rma", "arm", "mrao", "bump", "disp", "displacement", "specular", "gloss",
    "emissive", "emission", "cavity", "curvature", "opacity", "lut", "placeholder", "checker",
];
const TECHNICAL_MAP_PHRASES: &[&str] = &["bar-fill", "layer 0"];
const TEXTURE_DIRS: &[&str] = &[
    "textures", "texture", "tex", "materials", "material", "mat", "pbr", "uv", "maps",
    "lightmaps", "tilesets", "tileset",
];
const TEXTURE_TOKENS: &[&str] = &[
    "basecolor", "albedo", "diffuse", "uv", "bake", "baked", "lightmap", "shadowmap", "cubemap",
    "skybox", "tilemap", "tileset", "swatch", "palette", "noise",
];
const INTERMEDIATE_DIRS: &[&str] = &[
    "sheets", "spritesheets", "atlas", "atlases", "keyed", "slices", "slice", "raw", "fixes",
    "debug", "test", "tests", "experiments", "feedback", "thumbs", "thumb",
];
const INTERMEDIATE_TOKENS: &[&str] = &[
    "sheet", "spritesheet", "atlas", "keyed", "green", "magenta", "chroma", "compare",
    "comparison", "diff", "contact", "overview", "numbered", "grid", "debug", "check", "safe",
    "raw", "clay", "blockout", "wireframe", "regions", "legend", "index", "logo", "icon",
    "cursor", "badge", "slot", "frame", "bar", "knob", "empty", "turntable", "reimport",
    "procedural", "annotated",
];
const RASTER_EXTS: &[&str] = &["png", "jpg", "jpeg", "webp", "gif", "avif", "bmp", "tga"];

fn any_ci(list: &[&str], value: &str) -> bool {
    list.iter().any(|item| value.eq_ignore_ascii_case(item))
}

type CoverTier = (bool, bool, bool, bool, bool, bool, bool, i8, bool, bool, bool, bool);

#[derive(Clone, Copy)]
pub(crate) struct CoverCandidate<'a> {
    file: &'a FileEntry,
    tier: CoverTier,
    px_bucket: u64,
    prefer_opaque: bool,
}

impl<'a> CoverCandidate<'a> {
    pub(crate) fn is_raster(file: &FileEntry) -> bool {
        file.kind == FileKind::Image && any_ci(RASTER_EXTS, extension(&file.path))
    }

    pub(crate) fn new(file: &'a FileEntry, status: &str, set_cover: bool) -> Option<Self> {
        if !Self::is_raster(file) {
            return None;
        }
        let ext = extension(&file.path);
        let basename = name(&file.path);
        let stem = basename.rsplit_once('.').map_or(basename, |(s, _)| s);
        let tok_hit = |list: &[&str]| {
            stem.split(|c: char| !c.is_ascii_alphanumeric())
                .any(|tok| any_ci(list, tok))
        };
        let dir_hit = |list: &[&str]| {
            file.path
                .rsplit_once('/')
                .is_some_and(|(dir, _)| dir.split('/').any(|seg| any_ci(list, seg)))
        };
        let is_technical = tok_hit(TECHNICAL_MAP_TOKENS)
            || TECHNICAL_MAP_PHRASES.iter().any(|term| {
                basename
                    .as_bytes()
                    .windows(term.len())
                    .any(|part| part.eq_ignore_ascii_case(term.as_bytes()))
            });
        let is_texture = dir_hit(TEXTURE_DIRS) || tok_hit(TEXTURE_TOKENS);
        let is_intermediate = dir_hit(INTERMEDIATE_DIRS) || tok_hit(INTERMEDIATE_TOKENS);
        let status_rank: i8 = match status {
            "approved" => 3,
            "in_review" => 2,
            "unreviewed" => 1,
            "draft" | "archived" => 0,
            "rejected" => -1,
            _ => 1,
        };
        let tiny = file.width.is_some_and(|w| w < 64) || file.height.is_some_and(|h| h < 64);
        let (hero_landscape, pot_square, good_aspect, substantial, pixels) =
            file.width.zip(file.height).map_or(
                (false, false, false, false, 0u64),
                |(w, h)| {
                    let ratio = if h > 0 { w as f64 / h as f64 } else { 0.0 };
                    (
                        w >= 640 && h >= 360 && (1.25..=2.2).contains(&ratio),
                        w > 0 && w == h && w.is_power_of_two(),
                        w >= 128 && h >= 128 && (0.75..=2.4).contains(&ratio),
                        w >= 128 && h >= 128,
                        (w as u64).saturating_mul(h as u64),
                    )
                },
            );
        let px_bucket = pixels.min(2_500_000) / 250_000;
        let prefer_opaque = any_ci(&["jpg", "jpeg", "webp", "avif"], ext);
        Some(Self {
            file,
            tier: (
                !is_technical,
                !tiny,
                status_rank >= 0,
                !file.noise,
                !is_texture,
                !is_intermediate,
                set_cover,
                status_rank,
                hero_landscape,
                !pot_square,
                good_aspect,
                substantial,
            ),
            px_bucket,
            prefer_opaque,
        })
    }

    fn key(self) -> (CoverTier, u64, bool, u64, Reverse<&'a str>) {
        (
            self.tier,
            self.px_bucket,
            self.prefer_opaque,
            self.file.size,
            Reverse(&self.file.path),
        )
    }

    pub(crate) fn consider(best: &mut Option<Self>, candidate: Option<Self>) {
        if let Some(candidate) = candidate
            && best.is_none_or(|current| candidate.key() > current.key())
        {
            *best = Some(candidate);
        }
    }

    fn push_top(pool: &mut Vec<Self>, candidate: Option<Self>, limit: usize) {
        let Some(candidate) = candidate else {
            return;
        };
        let at = pool.partition_point(|other| other.key() > candidate.key());
        if at < limit {
            if pool.len() == limit {
                pool.pop();
            }
            pool.insert(at, candidate);
        }
    }

    pub(crate) fn preview(self) -> CoverPreview<'a> {
        CoverPreview {
            path: &self.file.path,
            mtime: timestamp(self.file.mtime),
        }
    }
}

/// Select a bounded shortlist of candidate covers across top active visual zones for background pixel scoring.
pub(crate) fn cover_shortlist(repo: &Repo) -> Vec<&FileEntry> {
    const MAX_ZONES: usize = 6;
    const PER_ZONE: usize = 5;
    let zone_count = repo.settings.config.zones.len() + 1;
    let unzoned = zone_count - 1;
    let mut pools: Vec<Vec<CoverCandidate<'_>>> = vec![Vec::new(); zone_count];
    let mut bytes = vec![0u64; zone_count];
    let mut visual = vec![0usize; zone_count];
    let mut code = vec![0usize; zone_count];
    let mut doc = vec![0usize; zone_count];
    for f in &repo.files {
        let z = f.zone.unwrap_or(unzoned);
        bytes[z] += f.size;
        match f.kind {
            FileKind::Image | FileKind::Model => visual[z] += 1,
            FileKind::Code => code[z] += 1,
            FileKind::Doc => doc[z] += 1,
            _ => {}
        }
        CoverCandidate::push_top(&mut pools[z], CoverCandidate::new(f, "unreviewed", false), PER_ZONE);
    }
    let mut order: Vec<usize> = (0..zone_count)
        .filter(|&z| {
            let role = repo
                .zone((z < unzoned).then_some(z))
                .map_or(ZoneRole::Experiment, |(_, cfg)| cfg.role);
            !matches!(role, ZoneRole::Ephemeral | ZoneRole::Code | ZoneRole::Tool)
                && visual[z] > 0
                && visual[z] > code[z]
                && visual[z] >= doc[z]
                && !pools[z].is_empty()
        })
        .collect();
    order.sort_by(|&a, &b| bytes[b].cmp(&bytes[a]).then(a.cmp(&b)));
    let mut out = Vec::new();
    for z in order.into_iter().take(MAX_ZONES) {
        out.extend(pools[z].iter().map(|c| c.file));
    }
    out
}

fn ephemeral_hotspots(repo: &Repo) -> Vec<SizeEntry> {
    const MAX_DEPTH: usize = 2;
    const LIMIT: usize = 6;

    struct Hotspot<'a> {
        path: &'a str,
        bytes: u64,
        files: usize,
        zone: &'a str,
        depth: usize,
        child_bytes: u64,
    }

    let cfg = &repo.settings.config;
    // Accumulate only ephemeral-owned files, stopping at any non-ephemeral ancestor directory
    // so mixed-role subtrees never inflate or double-count ephemeral totals.
    let mut totals: BTreeMap<&str, (u64, usize, &str)> = BTreeMap::new();
    for f in &repo.files {
        if repo
            .zone(f.zone)
            .is_none_or(|(_, z)| z.role != ZoneRole::Ephemeral)
        {
            continue;
        }
        for dir in parents(&f.path).take_while(|p| !p.is_empty()) {
            let Some((dz, _)) = repo
                .zone(cfg.owner(dir).map(|(i, _)| i))
                .filter(|(_, z)| z.role == ZoneRole::Ephemeral)
            else {
                break;
            };
            let entry = totals.entry(dir).or_insert((0, 0, dz));
            entry.0 += f.size;
            entry.1 += 1;
        }
    }

    let mut dirs: HashMap<&str, Hotspot<'_>> = HashMap::with_capacity(totals.len());
    // BTreeMap visits ancestors before descendants.
    for (path, (bytes, files, zone)) in totals {
        if files == 0 || bytes == 0 {
            continue;
        }
        let p = parent(path);
        let depth = if let Some(ancestor) = dirs.get_mut(p) {
            ancestor.child_bytes += bytes;
            ancestor.depth + 1
        } else {
            0
        };
        dirs.insert(path, Hotspot { path, bytes, files, zone, depth, child_bytes: 0 });
    }

    let can_expand = |dir: &Hotspot<'_>| dir.child_bytes >= dir.bytes.div_ceil(2);
    let mut top: Vec<&Hotspot<'_>> = Vec::with_capacity(LIMIT.min(dirs.len()));
    for dir in dirs.values().filter(|dir| {
        dir.depth <= MAX_DEPTH
            && (dir.depth == MAX_DEPTH || !can_expand(dir))
            && parents(dir.path).take(dir.depth).all(|p| can_expand(&dirs[p]))
    }) {
        let rank = (Reverse(dir.bytes), dir.path);
        let at = top.partition_point(|other| (Reverse(other.bytes), other.path) < rank);
        if at < LIMIT {
            if top.len() == LIMIT {
                top.pop();
            }
            top.insert(at, dir);
        }
    }
    top.into_iter()
        .map(|dir| SizeEntry {
            path: Arc::from(dir.path),
            bytes: dir.bytes,
            files: dir.files,
            zone: Some(dir.zone.into()),
            role: Some(ZoneRole::Ephemeral),
        })
        .collect()
}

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
            cover: None,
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
        cover: None,
    });
    const ZONE_COVER_POOL: usize = 8;
    let mut covers: Vec<Vec<CoverCandidate<'_>>> = vec![Vec::new(); zones.len()];
    let set_covers: HashSet<&str> = c
        .sets
        .values()
        .filter(|s| s.info.state == SetState::Confirmed)
        .filter_map(|s| s.cover.as_deref())
        .collect();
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
        let zone = f.zone.unwrap_or(unzoned);
        let z = &mut zones[zone];
        z.files += 1;
        z.bytes += f.size;
        *z.kinds.get_mut(f.kind.as_str()).unwrap() += 1;
        *totals.kinds.get_mut(f.kind.as_str()).unwrap() += 1;
        let mut status = "unreviewed";
        if f.kind.media() {
            status = c
                .assets
                .get(f.path.as_ref())
                .map_or("unreviewed", |a| a.effective_status(|| repo.hash(f)).as_str());
            *statuses.get_mut(status).unwrap() += 1;
            z.review_todo += usize::from(status == "in_review");
        }
        CoverCandidate::push_top(
            &mut covers[zone],
            CoverCandidate::new(f, status, set_covers.contains(f.path.as_ref())),
            ZONE_COVER_POOL,
        );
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
    let mut cached_files: Vec<&FileEntry> = Vec::new();
    for (zone, pool) in zones.iter().zip(&covers) {
        if !matches!(zone.role, ZoneRole::Ephemeral | ZoneRole::Code | ZoneRole::Tool) {
            cached_files.extend(pool.iter().map(|cand| cand.file));
        }
    }
    let visual_scores = i.cached_cover_scores(&cached_files);
    let mut dup_group_by_path: HashMap<&str, usize> = HashMap::new();
    for (gid, group) in h.duplicates.iter().enumerate() {
        for p in &group.paths {
            dup_group_by_path.insert(p.as_ref(), gid);
        }
    }
    // Active visual zones choose first so hidden/ephemeral zones cannot steal their covers.
    let mut zone_order: Vec<usize> = (0..zones.len()).collect();
    zone_order.sort_by(|&a, &b| {
        let active_vis = |z: &ZoneSummary<'_>| {
            !matches!(z.role, ZoneRole::Ephemeral | ZoneRole::Code | ZoneRole::Tool)
                && z.agent_policy != AgentPolicy::IgnoreByDefault
        };
        active_vis(&zones[b])
            .cmp(&active_vis(&zones[a]))
            .then(zones[b].bytes.cmp(&zones[a].bytes))
            .then(a.cmp(&b))
    });
    type SizeSig = (u64, Option<usize>, Option<usize>);
    let mut used_by_sig: HashMap<SizeSig, Vec<&FileEntry>> = HashMap::new();
    let mut used_dups: HashSet<usize> = HashSet::new();
    for idx in zone_order {
        let pool = &mut covers[idx];
        if pool.is_empty() {
            continue;
        }
        let hard = |t: CoverTier| (t.0, t.1, t.2, t.3, t.4, t.5, t.6, t.7);
        // Pick the best hard tier among non-undecodable candidates so a known corrupt file never wins.
        let best_hard = pool
            .iter()
            .filter(|c| visual_scores.get(c.file.path.as_ref()) != Some(&CoverScore::Undecodable))
            .map(|c| hard(c.tier))
            .max()
            .unwrap_or_else(|| hard(pool[0].tier));
        let rank = |cand: CoverCandidate<'a>| {
            let score = visual_scores.get(cand.file.path.as_ref()).copied();
            let usable = score != Some(CoverScore::Undecodable);
            let vq = match score {
                Some(CoverScore::Scored(v)) => Some(v),
                _ => None,
            };
            (
                usable,
                hard(cand.tier) == best_hard,
                vq.is_some(),
                vq.unwrap_or(0),
                cand.tier,
                cand.px_bucket,
                cand.prefer_opaque,
                cand.file.size,
                Reverse(cand.file.path.as_ref()),
            )
        };
        pool.sort_by(|&a, &b| rank(b).cmp(&rank(a)));
        let chosen = pool
            .iter()
            .copied()
            .find(|cand| {
                if let Some(&gid) = dup_group_by_path.get(cand.file.path.as_ref())
                    && used_dups.contains(&gid)
                {
                    return false;
                }
                let sig = (cand.file.size, cand.file.width, cand.file.height);
                let Some(prev) = used_by_sig.get(&sig) else {
                    return true;
                };
                // Only hash on exact (size, width, height) collision to verify identical content.
                let Some(hash) = repo.hash(cand.file) else {
                    return true;
                };
                !prev.iter().any(|other| repo.hash(other) == Some(hash))
            })
            .unwrap_or(pool[0]);
        used_by_sig
            .entry((chosen.file.size, chosen.file.width, chosen.file.height))
            .or_default()
            .push(chosen.file);
        if let Some(&gid) = dup_group_by_path.get(chosen.file.path.as_ref()) {
            used_dups.insert(gid);
        }
        zones[idx].cover = Some(chosen.preview());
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
        ephemeral_hotspots: ephemeral_hotspots(repo),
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
