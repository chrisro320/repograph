use std::{borrow::Cow, collections::BTreeMap};

use anyhow::{Result, ensure};
use serde::Serialize;

use crate::{
    api::{AgentPolicy, FileKind, ZoneRole},
    kinds::extension,
    paths::{below, name, parent},
    scan::{FileEntry, Repo},
};

pub type Counts<'a> = BTreeMap<Cow<'a, str>, usize>;
#[derive(Serialize)]
pub struct CliTree<'a> {
    pub repo: &'a str,
    pub bytes: u64,
    pub files: usize,
    pub zones: Vec<CliZone<'a>>,
}
#[derive(Serialize)]
pub struct CliZone<'a> {
    pub id: &'a str,
    pub label: &'a str,
    pub role: ZoneRole,
    pub agent_policy: AgentPolicy,
    pub description: &'a str,
    pub paths: &'a [String],
    pub bytes: u64,
    pub files: usize,
    pub hidden: bool,
    pub root: Vec<CliDir<'a>>,
}
#[derive(Serialize)]
pub struct CliDir<'a> {
    pub path: &'a str,
    pub bytes: u64,
    pub files: usize,
    pub collapsed: bool,
    pub ext_counts: Counts<'a>,
    pub listed_files: Vec<&'a str>,
    pub more_files: usize,
    pub dirs: Vec<CliDir<'a>>,
    #[serde(skip)]
    pub hidden: bool,
    #[serde(skip)]
    pub remainder: Counts<'a>,
}
#[derive(Default)]
struct Branch<'a> {
    path: &'a str,
    bytes: u64,
    files: usize,
    media: usize,
    counts: Counts<'a>,
    direct: Vec<&'a FileEntry>,
    dirs: BTreeMap<&'a str, Branch<'a>>,
}
fn ext(path: &str) -> Cow<'_, str> {
    let e = extension(path);
    if e.is_empty() {
        Cow::Borrowed("(none)")
    } else if e.bytes().any(|b| b.is_ascii_uppercase()) {
        Cow::Owned(e.to_ascii_lowercase())
    } else {
        Cow::Borrowed(e)
    }
}
impl<'a> Branch<'a> {
    fn add(&mut self, f: &'a FileEntry, e: Cow<'a, str>) {
        self.bytes += f.size;
        self.files += 1;
        self.media += usize::from(f.kind.media());
        *self.counts.entry(e.clone()).or_default() += 1;
        let start = self.path.len() + usize::from(!self.path.is_empty());
        if let Some(slash) = f.path[start..].find('/') {
            let path = &f.path[..start + slash];
            self.dirs
                .entry(path)
                .or_insert_with(|| Self {
                    path,
                    ..Self::default()
                })
                .add(f, e);
        } else {
            self.direct.push(f);
        }
    }
    fn finish(
        mut self,
        repo: &Repo,
        zone: Option<usize>,
        depth: usize,
        include_noise: bool,
    ) -> CliDir<'a> {
        let hidden = !include_noise && repo.settings.noise(self.path, true, zone);
        let collapsed = hidden || self.media > self.files / 2 || depth == 0;
        let mut out = CliDir {
            path: self.path,
            bytes: self.bytes,
            files: self.files,
            collapsed,
            ext_counts: self.counts,
            listed_files: Vec::new(),
            more_files: 0,
            dirs: Vec::new(),
            hidden,
            remainder: BTreeMap::new(),
        };
        if !collapsed {
            out.dirs = self
                .dirs
                .into_values()
                .map(|d| d.finish(repo, zone, depth - 1, include_noise))
                .collect();
            // A directory may also contain hundreds of non-code inputs. Surface its
            // readable entry points before consuming the listing budget on data files.
            self.direct.sort_by_key(|f| match f.kind {
                FileKind::Doc => 0,
                FileKind::Code => 1,
                _ => 2,
            });
            for f in self.direct {
                if out.listed_files.len() < 12 && (include_noise || !f.noise) {
                    out.listed_files.push(name(&f.path));
                } else {
                    out.more_files += 1;
                    *out.remainder.entry(ext(&f.path)).or_default() += 1;
                }
            }
        }
        out
    }
}

pub fn build<'a>(
    repo: &'a Repo,
    filter: Option<&str>,
    depth: usize,
    include_noise: bool,
) -> Result<CliTree<'a>> {
    let config = &repo.settings.config;
    ensure!(
        filter.is_none_or(|id| id == "_unzoned" || config.zones.contains_key(id)),
        "unknown zone: {}",
        filter.unwrap_or("")
    );
    let mut zones: Vec<_> = config
        .zones
        .iter()
        .map(|(id, z)| CliZone {
            id: id.as_str(),
            label: z.label.as_str(),
            role: z.role,
            agent_policy: z.agent_policy,
            description: &z.description,
            paths: &z.paths,
            bytes: 0,
            files: 0,
            hidden: z.hidden() && !include_noise,
            root: vec![],
        })
        .collect();
    let unzoned = zones.len();
    zones.push(CliZone {
        id: "_unzoned",
        label: "Unzoned",
        role: ZoneRole::Experiment,
        agent_policy: AgentPolicy::ReadOnDemand,
        description: "Files outside configured zones",
        paths: &[],
        bytes: 0,
        files: 0,
        hidden: false,
        root: vec![],
    });
    let mut roots: Vec<BTreeMap<&str, Branch<'a>>> =
        (0..zones.len()).map(|_| BTreeMap::new()).collect();
    for f in &repo.files {
        let idx = f.zone.unwrap_or(unzoned);
        let zone = &mut zones[idx];
        zone.bytes += f.size;
        zone.files += 1;
        if zone.hidden || filter.is_some_and(|id| id != zone.id) {
            continue;
        }
        let prefix = zone
            .paths
            .iter()
            .filter(|p| below(&f.path, p))
            .max_by_key(|p| p.len())
            .map_or("", String::as_str);
        let path = if f.path.as_ref() == prefix {
            parent(prefix)
        } else {
            prefix
        };
        roots[idx]
            .entry(path)
            .or_insert_with(|| Branch {
                path,
                ..Branch::default()
            })
            .add(f, ext(&f.path));
    }
    for (idx, (zone, roots)) in zones.iter_mut().zip(roots).enumerate() {
        zone.root = roots
            .into_values()
            .map(|b| b.finish(repo, (idx != unzoned).then_some(idx), depth, include_noise))
            .collect();
    }
    zones.retain(|z| {
        (z.id != "_unzoned" || z.files > 0 || filter == Some("_unzoned"))
            && filter.is_none_or(|id| id == z.id)
    });
    Ok(CliTree {
        repo: &config.project.name,
        files: repo.files.len(),
        bytes: repo.dirs[""].bytes,
        zones,
    })
}
