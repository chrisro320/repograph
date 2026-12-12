use super::{
    broken::broken,
    duplicates::{candidates, duplicates},
    hotspots::hotspots,
    naming::naming,
    usage::orphans,
};
use crate::{
    api::{DuplicateGroup, Hygiene, JobState},
    refs::index::RefIndex,
    scan::Repo,
};
use anyhow::{Result, bail};
use std::{
    sync::{
        Arc, RwLock,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    thread::{self, JoinHandle},
};
#[derive(Default, Clone)]
pub struct HygieneView {
    report: Hygiene,
    by_path: Arc<std::collections::HashMap<Arc<str>, usize>>,
    refs_updated: bool,
}
impl HygieneView {
    pub fn report(&self) -> &Hygiene {
        &self.report
    }
    pub fn duplicate(&self, p: &str) -> Option<&DuplicateGroup> {
        self.by_path.get(p).map(|&n| &self.report.duplicates[n])
    }
}
struct Shared {
    report: RwLock<HygieneView>,
    cancelled: AtomicBool,
    done: AtomicUsize,
}
pub struct HygieneJob {
    shared: Arc<Shared>,
    worker: JoinHandle<()>,
}
impl HygieneJob {
    pub fn start(repo: Arc<Repo>, refs: Arc<RefIndex>) -> Result<Self> {
        let shared = Arc::new(Shared {
            report: RwLock::new(HygieneView {
                report: Hygiene {
                    naming_enabled: repo.settings.config.zones.values().any(|zone| zone.naming_rule.is_some()),
                    ..Hygiene::with_ref_scope(refs.scope.clone())
                },
                by_path: Arc::default(),
                refs_updated: false,
            }),
            cancelled: AtomicBool::new(false),
            done: AtomicUsize::new(0),
        });
        let s = shared.clone();
        let worker = thread::Builder::new()
            .name("repograph-hygiene".into())
            .spawn(move || {
                let candidates = candidates(&repo);
                {
                    let mut guard = s.report.write().unwrap();
                    let r = &mut guard.report;
                    r.state = JobState::Running;
                    r.progress.state = r.state;
                    r.progress.total = candidates.len();
                }
                let orphans = orphans(&repo, &refs);
                let naming = naming(&repo);
                let broken = broken(&repo, &refs);
                let hotspots = hotspots(&repo);
                {
                    let mut guard = s.report.write().unwrap();
                    if !guard.refs_updated {
                        guard.report.orphans = Arc::new(orphans);
                        guard.report.broken = Arc::new(broken);
                    }
                    let r = &mut guard.report;
                    r.naming = Arc::new(naming);
                    r.hotspots = Arc::new(hotspots);
                }
                let (hashes, formats) = rayon::join(
                    || duplicates(&repo, &candidates, &s.done, &s.cancelled),
                    || super::formats::mismatches(&repo, &s.cancelled),
                );
                let lookup = hashes
                    .as_ref()
                    .map(|groups| {
                        groups
                            .iter()
                            .enumerate()
                            .flat_map(|(n, g)| g.paths.iter().map(move |p| (p.clone(), n)))
                            .collect()
                    })
                    .unwrap_or_default();
                let mut guard = s.report.write().unwrap();
                let HygieneView { report: r, by_path, .. } = &mut *guard;
                match (hashes, formats) {
                    (Ok(groups), Ok(formats)) => {
                        *by_path = Arc::new(lookup);
                        r.format_mismatches = Arc::new(formats);
                        r.duplicate_wasted_bytes = groups.iter().map(|g| g.wasted).sum();
                        r.duplicates = Arc::new(groups);
                        r.state = JobState::Ready;
                    }
                    (Err(e), _) | (_, Err(e)) => {
                        r.state = JobState::Error;
                        r.progress.error = Some(format!("{e:#}"));
                    }
                }
                r.progress.done = s.done.load(Ordering::Relaxed);
                r.progress.state = r.state;
            })?;
        Ok(Self { shared, worker })
    }
    pub fn refresh_refs(&self, repo: &Repo, refs: &RefIndex) {
        let orphans = Arc::new(orphans(repo, refs));
        let broken = Arc::new(broken(repo, refs));
        let mut guard = self.shared.report.write().unwrap();
        guard.refs_updated = true;
        guard.report.orphans = orphans;
        guard.report.broken = broken;
    }
    pub fn cancel(&self) {
        self.shared.cancelled.store(true, Ordering::Relaxed);
    }
    pub fn snapshot(&self) -> Hygiene {
        self.view().report
    }
    pub fn view(&self) -> HygieneView {
        let mut report = self.shared.report.read().unwrap().clone();
        report.report.progress.done = self
            .shared
            .done
            .load(Ordering::Relaxed)
            .min(report.report.progress.total);
        report
    }
    pub fn wait(self) -> Result<Hygiene> {
        self.worker
            .join()
            .map_err(|_| anyhow::anyhow!("hygiene worker panicked"))?;
        let report = self.shared.report.read().unwrap().report.clone();
        if let Some(error) = &report.progress.error {
            bail!("{error}");
        }
        Ok(report)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Settings;
    use std::fs;
    #[test]
    fn groups_by_content_not_just_size_and_counts_all_wasted_copies() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path();
        fs::create_dir(root.join("dist")).unwrap();
        for (p, data) in [
            ("a.png", "abc"),
            ("dist/copy.png", "abc"),
            ("z.png", "abc"),
            ("different.png", "xyz"),
            ("large.png", "only copy"),
            ("a.txt", ""),
            ("b.txt", ""),
        ] {
            fs::write(root.join(p), data).unwrap();
        }
        let mut settings = Settings::inferred(root).unwrap();
        settings.config.scan.gitignore = false;
        let repo = Arc::new(Repo::scan(root.into(), settings).unwrap());
        let refs = Arc::new(RefIndex::scan(&repo).unwrap());
        let job = HygieneJob::start(repo, refs).unwrap();
        let snapshot = job.snapshot();
        assert!(snapshot.progress.done <= snapshot.progress.total);
        let h = job.wait().unwrap();
        assert_eq!(h.state, JobState::Ready);
        assert_eq!((h.progress.done, h.progress.total), (4, 4));
        assert_eq!(h.duplicates.len(), 1);
        assert_eq!(
            h.duplicates[0].hash,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            h.duplicates[0]
                .paths
                .iter()
                .map(AsRef::as_ref)
                .collect::<Vec<&str>>(),
            ["a.png", "dist/copy.png", "z.png"]
        );
        assert_eq!(h.duplicate_wasted_bytes, 6);
        assert_eq!(h.orphans.len(), 5);
        assert_eq!(h.hotspots[0].path.as_ref(), "dist");
    }
    #[test]
    fn hotspots_and_duplicates_rank_managed_content_and_flag_noise() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path();
        for (p, data) in [
            ("web/src/a.png", "abcde"),
            ("web/cache/big.bin", "0123456789012345678901234567890123456789"),
            ("web/cache/deep/b.png", "abcde"),
            ("cache/c.png", "abcde"),
            ("art/one.png", "same"),
            ("art/two.png", "same"),
        ] {
            fs::create_dir_all(root.join(p).parent().unwrap()).unwrap();
            fs::write(root.join(p), data).unwrap();
        }
        fs::write(root.join("rg.toml"), "[scan]\ngitignore=false\nnoise_dirs=['cache']\n").unwrap();
        let settings = Settings::load(root, Some(&root.join("rg.toml"))).unwrap();
        let repo = Arc::new(Repo::scan(root.into(), settings).unwrap());
        let refs = Arc::new(RefIndex::scan(&repo).unwrap());
        let h = HygieneJob::start(repo, refs).unwrap().wait().unwrap();
        let rows: Vec<_> = h.hotspots.iter().map(|s| (s.path.as_ref(), s.bytes, s.files, s.noise)).collect();
        assert!(rows.contains(&("web", 5, 1, false)), "{rows:?}");
        assert!(rows.contains(&("web/cache", 45, 2, true)), "{rows:?}");
        assert!(rows.contains(&("cache", 5, 1, true)), "{rows:?}");
        assert!(!rows.iter().any(|r| r.0 == "web/cache/deep"), "{rows:?}");
        let groups: Vec<_> = h.duplicates.iter().map(|g| (g.paths.len(), g.noise)).collect();
        assert_eq!(groups, [(3, true), (2, false)]);
    }
    #[test]
    fn exact_stable_source_required_for_usage() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for d in ["images", "tmp", "dist", "old"] {
            fs::create_dir(root.join(d)).unwrap();
        }
        for n in ["folder", "task", "built", "real", "archived"] {
            fs::write(root.join(format!("images/{n}.png")), n).unwrap();
        }
        fs::write(
            root.join("guide.md"),
            "[folder](images/) and [real](images/real.png)",
        )
        .unwrap();
        fs::write(root.join("tmp/research.md"), "![task](../images/task.png)").unwrap();
        fs::write(
            root.join("dist/app.js"),
            "const pic = '../images/built.png'",
        )
        .unwrap();
        fs::write(root.join("old/guide.md"), "![old](../images/archived.png)").unwrap();
        fs::write(root.join("repograph.toml"), "[scan]\ngitignore=false\n[infer]\nephemeral_dirs=['tmp']\n[zones.past]\npaths=['old']\nrole='archive'").unwrap();
        let repo = Arc::new(Repo::scan(root.into(), Settings::load(root, None).unwrap()).unwrap());
        let refs = Arc::new(RefIndex::scan(&repo).unwrap());
        let task = refs.usage("images/task.png");
        assert_eq!((task.inbound, task.ephemeral_refs, task.via_dir, task.used), (0, 1, 1, false));
        assert_eq!(refs.usage("images/real.png").inbound, 1);
        assert_eq!(refs.usage("images/archived.png").inbound, 1);
        let h = HygieneJob::start(repo, refs).unwrap().wait().unwrap();
        let evidence: Vec<_> = h
            .orphans
            .iter()
            .map(|o| (o.path.as_ref(), o.via_dir, o.ephemeral_refs))
            .collect();
        assert_eq!(
            evidence,
            [
                ("images/built.png", 1, 1),
                ("images/folder.png", 1, 0),
                ("images/task.png", 1, 1)
            ]
        );
    }
}
#[cfg(test)]
mod view_tests {
    use super::*;
    use crate::{api::CatalogFile, assets::{AssetQuery, PageCache}, index::Index};
    #[test]
    fn duplicate_lookup_is_published_with_its_report() {
        let d = tempfile::tempdir().unwrap();
        for p in ["a.glb", "b.glb"] {
            std::fs::write(d.path().join(p), "identical").unwrap();
        }
        let i = Index::build(
            d.path().into(),
            crate::config::Settings::inferred(d.path()).unwrap(),
        ).unwrap();
        let cache = PageCache::default();
        let c = CatalogFile::default();
        let q = AssetQuery { reference: Some("duplicate"), ..Default::default() };
        let pending = HygieneView::default();
        assert_eq!(cache.page(&i, &pending, &c, "empty", &q).unwrap().total, 0);
        let job = HygieneJob::start(i.repo.clone(), i.refs.clone()).unwrap();
        let HygieneJob { shared, worker } = job;
        worker.join().unwrap();
        let view = shared.report.read().unwrap();
        assert!(std::ptr::eq(
            view.duplicate("a.glb").unwrap(),
            &view.report().duplicates[0]
        ));
        assert!(view.duplicate("absent").is_none());
        let page = cache.page(&i, &view, &c, "empty", &q).unwrap();
        assert_eq!(page.total, 2);
        assert_eq!(page.items[0].dup_group, page.items[1].dup_group);
        assert!(page.items[0].dup_group.is_some());
    }
}
