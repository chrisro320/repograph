use super::Repo;
use crate::paths::{name, parent, parents};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, OnceLock, RwLock},
};

#[derive(Clone, Copy)]
struct Probe {
    excluded: bool,
    external: bool,
}

struct Parent {
    physical: Option<PathBuf>,
    rules: OnceLock<super::ignores::Directory>,
}

#[derive(Default)]
pub(super) struct Probes {
    paths: RwLock<HashMap<Box<str>, Probe>>,
    parents: RwLock<HashMap<Box<str>, Arc<Parent>>>,
}

impl Repo {
    fn could_be_on_disk(&self, path: &str) -> bool {
        self.omitted.is_none()
            && std::iter::once(path)
                .chain(parents(path))
                .any(|p| self.pruned.contains(p))
    }

    fn probe_parent(&self, rel: &str) -> Arc<Parent> {
        if let Some(dir) = self.probes.parents.read().unwrap().get(rel) {
            return dir.clone();
        }
        let dir = Arc::new(Parent {
            physical: self.root.join(rel).canonicalize().ok(),
            rules: OnceLock::new(),
        });
        self.probes
            .parents
            .write()
            .unwrap()
            .insert(rel.into(), dir.clone());
        dir
    }

    fn probe(&self, path: &str) -> Probe {
        if let Some(hit) = self.probes.paths.read().unwrap().get(path) {
            return *hit;
        }
        let parent = self.probe_parent(parent(path));
        let entry = parent.physical.as_ref().and_then(|dir| {
            let disk = dir.join(name(path));
            let meta = std::fs::symlink_metadata(&disk).ok()?;
            if meta.is_symlink() {
                let disk = disk.canonicalize().ok()?;
                Some((disk.is_dir(), disk.starts_with(&self.root)))
            } else {
                Some((meta.is_dir(), dir.starts_with(&self.root)))
            }
        });
        let excluded = self.settings.config.scan.excluded(path)
            || self.settings.config.scan.gitignore
                && self.file(path).is_none()
                && !self.dirs.contains_key(path)
                && {
                    let logical = self.root.join(path);
                    if entry.is_some_and(|(dir, _)| dir) {
                        self.ignores.ignored(&logical, true)
                    } else {
                        parent
                            .rules
                            .get_or_init(|| self.ignores.directory(logical.parent().unwrap()))
                            .matches(&logical, false)
                    }
                };
        let hit = Probe {
            excluded,
            external: excluded && entry.is_some_and(|(_, inside)| inside),
        };
        self.probes.paths.write().unwrap().insert(path.into(), hit);
        hit
    }

    pub(crate) fn external_reference(&self, path: &str) -> bool {
        self.could_be_on_disk(path) && self.probe(path).external
    }

    pub(crate) fn excluded_reference(&self, path: &str) -> bool {
        if self.settings.config.scan.excluded(path) {
            return true;
        }
        if self.omitted.is_some()
            || !self.settings.config.scan.gitignore
            || self.file(path).is_some()
            || self.dirs.contains_key(path)
        {
            return false;
        }
        if self.could_be_on_disk(path) {
            self.probe(path).excluded
        } else {
            self.ignores.missing(path)
        }
    }
}
