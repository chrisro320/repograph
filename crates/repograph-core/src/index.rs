use crate::{
    config::Settings,
    docs::Docs,
    identity::Identity,
    refs::index::RefIndex,
    scan::{FileEntry, Repo},
};
use anyhow::Result;
use image::GenericImageView;
use rayon::prelude::*;
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::{Arc, Mutex, RwLock},
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum CoverScore {
    Scored(i32),
    Undecodable,
}
type CoverKey = (Arc<str>, Identity);
type CoverScoreCache = Arc<RwLock<HashMap<CoverKey, CoverScore>>>;
#[derive(Clone)]
pub struct Index {
    pub repo: Arc<Repo>,
    pub refs: Arc<RefIndex>,
    pub partition: Arc<crate::graph::Partition>,
    pub contributions: Arc<crate::refs::extracted::Contributions>,
    pub paths: Arc<crate::search::Paths>,
    pub symbols: Arc<crate::search::Symbols>,
    builtin_refs: Arc<RefIndex>,
    pub docs: Arc<Docs>,
    pub units: Arc<crate::units::Units>,
    rules: Arc<[Option<usize>]>,
    cover_scores: CoverScoreCache,
    cover_prewarm_lock: Arc<Mutex<()>>,
}
impl Index {
    pub fn with_contributions(&self, contributions: crate::refs::extracted::Contributions) -> Self {
        let refs = self.builtin_refs.with_extracted(&self.repo, &contributions);
        let partition = if Arc::ptr_eq(&refs, &self.refs) { self.partition.clone() }
            else { Arc::new(crate::graph::Partition::new(self.repo.clone(), refs.clone())) };
        Self { refs, partition,
            symbols: Arc::new(crate::search::Symbols::build(&contributions)),
            contributions: Arc::new(contributions), ..self.clone() }
    }
    fn rules(repo: &Repo) -> Arc<[Option<usize>]> {
        let rules = &repo.settings.config.taxonomy.rules;
        repo.files
            .iter()
            .map(|f| {
                let scope = f.scope?;
                rules
                    .iter()
                    .position(|r| r.scope == scope && r.glob.is_match(&f.path))
            })
            .collect()
    }
    pub(crate) fn indexed_scope(
        &self,
        f: &FileEntry,
        scope: Option<crate::api::Scope>,
    ) -> Option<crate::api::Scope> {
        use crate::api::{FileKind, Scope};
        scope.filter(|scope| match scope {
            Scope::Assets => !f.noise,
            Scope::Docs => f.kind != FileKind::Doc || self.docs.get(&f.path).is_some(),
        })
    }
    pub(crate) fn rule(&self, f: &crate::scan::FileEntry) -> Option<&str> {
        self.rules[f.ordinal].map(|n| {
            self.repo.settings.config.taxonomy.rules[n]
                .category
                .as_str()
        })
    }
    pub fn edited_config(&self, text: &str) -> Result<Option<Self>> {
        let settings = &self.repo.settings;
        let (cfg, reusable) = settings.organization_edit(&self.repo.root, text)?;
        Ok(reusable.then(|| self.with_organization(cfg, text)))
    }
    pub(crate) fn with_organization(&self, cfg: crate::config::Config, text: &str) -> Self {
        let old = &self.repo.settings;
        let same = cfg.taxonomy.same_matchers(&old.config.taxonomy);
        let modules_changed = cfg.modules != old.config.modules;
        let repo = Arc::new(self.repo.with_settings(old.with_organization(cfg.taxonomy, cfg.modules, text)));
        let rules = if same {
            self.rules.clone()
        } else {
            Self::rules(&repo)
        };
        let partition = if modules_changed {
            Arc::new(crate::graph::Partition::new(repo.clone(), self.refs.clone()))
        } else {
            self.partition.clone()
        };
        Self {
            repo,
            rules,
            partition,
            ..self.clone()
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
        let mut repo = Repo::scan_with_previous(root, cfg, previous.map(|i| i.repo.as_ref()))?;
        let docs = Docs::scan_with(&repo, previous.filter(|old| old.repo.root == repo.root))?;
        let units = crate::units::Units::scan(&mut repo, &docs);
        let repo = Arc::new(repo);
        let refs = Arc::new(RefIndex::scan_with(&repo, |p| docs.source(p), previous.map(|i| (i.repo.as_ref(), i.builtin_refs.as_ref())))?);
        let rules = Self::rules(&repo);
        let mut seeded = HashMap::new();
        if let Some(old) = previous.filter(|old| old.repo.root == repo.root) {
            let guard = old.cover_scores.read().unwrap();
            for f in &repo.files {
                let key = (f.path.clone(), f.identity);
                if let Some(&score) = guard.get(&key) {
                    seeded.insert(key, score);
                }
            }
        }
        Ok(Self {
            paths: Arc::new(crate::search::Paths::build(&repo)),
            symbols: Arc::default(),
            partition: Arc::new(crate::graph::Partition::new(repo.clone(), refs.clone())),
            repo,
            builtin_refs: refs.clone(),
            contributions: Arc::default(),
            refs,
            docs: Arc::new(docs),
            units: Arc::new(units),
            rules,
            cover_scores: Arc::new(RwLock::new(seeded)),
            cover_prewarm_lock: Arc::new(Mutex::new(())),
        })
    }
    pub(crate) fn cached_cover_scores<'a>(
        &self,
        files: &[&'a FileEntry],
    ) -> HashMap<&'a str, CoverScore> {
        let mut out = HashMap::with_capacity(files.len());
        let guard = self.cover_scores.read().unwrap();
        for &f in files {
            if let Some(&score) = guard.get(&(f.path.clone(), f.identity)) {
                out.insert(f.path.as_ref(), score);
            }
        }
        out
    }
    pub fn prewarm_cover_scores(&self) {
        let _flight = self.cover_prewarm_lock.lock().unwrap();
        let shortlist = crate::overview::cover_shortlist(&self.repo);
        if shortlist.is_empty() {
            return;
        }
        let mut seen = HashSet::with_capacity(shortlist.len());
        let missing: Vec<&FileEntry> = {
            let guard = self.cover_scores.read().unwrap();
            shortlist
                .into_iter()
                .filter(|f| {
                    seen.insert(f.path.as_ref())
                        && !guard.contains_key(&(f.path.clone(), f.identity))
                })
                .collect()
        };
        if missing.is_empty() {
            return;
        }
        let computed: Vec<(&FileEntry, Option<CoverScore>)> = missing
            .par_iter()
            .map(|&f| (f, score_image_pixels(&self.repo, f)))
            .collect();
        let mut guard = self.cover_scores.write().unwrap();
        for (f, score) in computed {
            if let Some(s) = score {
                guard.insert((f.path.clone(), f.identity), s);
            }
        }
    }
}

fn score_image_pixels(repo: &Repo, file: &FileEntry) -> Option<CoverScore> {
    const SW: u32 = 48;
    const SH: u32 = 27;
    let fd = crate::access::open(&repo.root, &repo.settings.config.scan, &file.path).ok()?;
    let meta = fd.metadata().ok()?;
    if Identity::of(&meta) != file.identity {
        return None;
    }
    let format = crate::media::Format::probe(&fd).ok().flatten();
    let img = match crate::thumbs::encode::raster_image(&fd, format) {
        Ok(img) => img,
        Err(image::ImageError::Decoding(_)) => return Some(CoverScore::Undecodable),
        Err(_) => return None,
    };
    let (w, h) = img.dimensions();
    if w == 0 || h == 0 {
        return Some(CoverScore::Undecodable);
    }
    let n = f64::from(SW * SH);
    let mut lumas = Vec::with_capacity((SW * SH) as usize);
    let mut border_lumas = Vec::with_capacity((2 * (SW + SH)) as usize);
    let mut opaque = 0u32;
    let mut dark = 0u32;
    let mut white = 0u32;
    let mut chroma = 0u32;
    let mut sat_sum = 0.0f64;
    for gy in 0..SH {
        let y = ((u64::from(gy) * u64::from(h)) / u64::from(SH)) as u32;
        for gx in 0..SW {
            let x = ((u64::from(gx) * u64::from(w)) / u64::from(SW)) as u32;
            let [r, g, b, a] = img.get_pixel(x, y).0;
            let luma = 0.299 * f64::from(r) + 0.587 * f64::from(g) + 0.114 * f64::from(b);
            lumas.push(luma);
            if gy == 0 || gy == SH - 1 || gx == 0 || gx == SW - 1 {
                border_lumas.push(luma);
            }
            if luma < 24.0 {
                dark += 1;
            }
            if r > 240 && g > 240 && b > 240 {
                white += 1;
            }
            if a >= 200 {
                opaque += 1;
                let (ru, gu, bu) = (u16::from(r), u16::from(g), u16::from(b));
                let is_green = gu > ru + 40 && gu > bu + 40 && gu > 90;
                let is_magenta = ru > gu + 45 && bu > gu + 45 && ru > 120;
                if is_green || is_magenta {
                    chroma += 1;
                }
                let maxc = r.max(g).max(b);
                let minc = r.min(g).min(b);
                if maxc > 0 {
                    sat_sum += f64::from(maxc - minc) / f64::from(maxc);
                }
            }
        }
    }
    let mean_l = lumas.iter().sum::<f64>() / n;
    let std_l = (lumas.iter().map(|l| (l - mean_l).powi(2)).sum::<f64>() / n).sqrt();
    let bn = border_lumas.len() as f64;
    let b_mean = border_lumas.iter().sum::<f64>() / bn;
    let b_std = (border_lumas.iter().map(|l| (l - b_mean).powi(2)).sum::<f64>() / bn).sqrt();
    let opaque_r = f64::from(opaque) / n;
    let dark_r = f64::from(dark) / n;
    let white_r = f64::from(white) / n;
    let chroma_r = f64::from(chroma) / n;
    let mean_sat = if opaque > 0 { sat_sum / f64::from(opaque) } else { 0.0 };

    let mut score = std_l.min(55.0) * 0.7 + b_std.min(35.0) * 0.85 + mean_sat.min(0.55) * 25.0;
    score += if (45.0..=185.0).contains(&mean_l) {
        25.0
    } else if (30.0..45.0).contains(&mean_l) || (185.0..=215.0).contains(&mean_l) {
        10.0
    } else {
        -25.0
    };
    if w >= 512 && h >= 320 {
        score += 15.0;
    }
    if opaque_r < 0.85 {
        score -= (0.85 - opaque_r) * 140.0;
    }
    if dark_r > 0.35 {
        score -= (dark_r - 0.35) * 100.0;
    }
    if white_r > 0.50 {
        score -= (white_r - 0.50) * 100.0;
    }
    if chroma_r > 0.15 {
        score -= (chroma_r - 0.15) * 200.0;
    }
    Some(CoverScore::Scored((score * 10.0).round() as i32))
}
