use super::Generation;
use anyhow::{Result, anyhow};
use repograph_core::{config::{PackCandidate, PackChoiceStore, PackChoices, pack_catalog}, impact::PackImpact, scan::Repo};
use std::{collections::HashMap, sync::{Arc, Mutex, OnceLock, atomic::{AtomicBool, Ordering::Relaxed}}, time::{Duration, Instant}};

#[derive(Default)]
struct Work {
    running: bool,
    again: bool,
    cache: HashMap<[u8; 32], Option<Arc<PackImpact>>>,
}

#[derive(Default)]
pub(crate) struct Impacts {
    catalog: OnceLock<Result<Vec<PackCandidate>, String>>,
    work: Mutex<Work>,
    cancelled: AtomicBool,
}

pub(crate) fn dismissals(repo: &Repo) -> Result<PackChoices> {
    PackChoiceStore::dismissals(&repo.root)?.map(|s| s.read()).transpose().map(Option::unwrap_or_default)
}

impl Impacts {
    pub fn catalog(&self, repo: &Repo) -> Result<&[PackCandidate]> {
        self.catalog.get_or_init(|| pack_catalog(repo).map_err(|e| format!("{e:#}"))).as_deref().map_err(|e| anyhow!("{e}"))
    }

    pub fn catalog_pending(&self) -> bool { self.catalog.get().is_none() && self.pending() }
    pub fn pending(&self) -> bool { self.work.lock().unwrap().running }
    pub fn cancel(&self) { self.cancelled.store(true, Relaxed); }
    pub fn get(&self, p: &PackCandidate) -> Option<Arc<PackImpact>> {
        self.work.lock().unwrap().cache.get(&p.revision).and_then(Clone::clone)
    }
    pub fn start(app: super::App, i: Arc<Generation>) {
        {
            let mut w = i.impacts.work.lock().unwrap();
            if w.running { w.again = true; return; }
            w.running = true;
        }
        tokio::task::spawn_blocking(move || loop {
            if let Err(e) = i.impacts.compute(&app, &i) { eprintln!("{}", repograph_core::tr!("server.message_135", e = format!("{e:#}"))); }
            let mut w = i.impacts.work.lock().unwrap();
            if !std::mem::take(&mut w.again) || i.impacts.cancelled.load(Relaxed) { w.running = false; break; }
        });
    }
    fn compute(&self, app: &super::App, i: &Generation) -> Result<()> {
        let deadline = Instant::now() + Duration::from_secs(12);
        let mut catalog = None;
        for p in self.catalog(&i.repo)? {
            if self.cancelled.load(Relaxed) || Instant::now() >= deadline { break; }
            if !p.detected || i.repo.settings.packs.iter().any(|a| a.name == p.info.name) || self.work.lock().unwrap().cache.contains_key(&p.revision) { continue; }
            if dismissals(&i.repo)?.contains_key(&p.info.name) { continue; }
            let cutoff = deadline.min(Instant::now() + Duration::from_secs(2));
            let catalog = match &catalog { Some(c) => c, None => catalog.insert(app.external_writer(i)?.read()?.1) };
            let impact = match i.pack_impact(&p.info.name, catalog, cutoff) {
                Ok(impact) => impact.map(Arc::new),
                Err(e) => { eprintln!("{}", repograph_core::tr!("server.message_136", arg0 = p.info.name, e = format!("{e:#}"))); None }
            };
            self.work.lock().unwrap().cache.insert(p.revision, impact);
        }
        Ok(())
    }
}
