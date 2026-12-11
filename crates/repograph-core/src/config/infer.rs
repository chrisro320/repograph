use super::*;
impl Config {
    pub(crate) fn infer_zones<'a>(
        &mut self,
        files: impl Iterator<Item = &'a str>,
        dirs: impl Iterator<Item = (&'a str, &'a crate::scan::DirInfo)>,
        contains: impl Fn(&str) -> bool,
    ) {
        let configured = self.zones.len();
        let root_files: Vec<_> = files
            .filter(|p| !p.contains('/') && self.owner(p).is_none())
            .map(str::to_owned)
            .collect();
        if !root_files.is_empty() {
            self.insert_inferred(
                "root".into(),
                Zone {
                    label: LocalizedText::from_key("config.infer.root_files", &[]),
                    paths: root_files,
                    role: ZoneRole::Canonical,
                    agent_policy: AgentPolicy::ReadFirst,
                    ..Default::default()
                },
            );
        }
        for (p, composition) in dirs.filter(|(p, _)| !p.is_empty() && !p.contains('/')) {
            let touched = self
                .zones
                .values()
                .take(configured)
                .flat_map(|z| &z.paths)
                .any(|path| below(p, path) || below(path, p));
            if touched {
                continue;
            }
            let marker = self
                .infer
                .code_markers
                .iter()
                .any(|n| contains(&format!("{p}/{n}")));
            self.infer_dir(p, marker, composition);
        }
    }
    fn infer_dir(&mut self, path: &str, project_marker: bool, composition: &crate::scan::DirInfo) {
        use AgentPolicy::*;
        use ZoneRole::*;
        let dot = path.starts_with('.') && path != ".repograph";
        let ephemeral = (dot && !composition.tracked && !composition.included)
            || composition.ignored
            || self.infer.ephemeral_dirs.iter().any(|p| p.eq_ignore_ascii_case(path));
        let half = composition.files / 2;
        let (role, agent_policy) = if ephemeral {
            (Ephemeral, IgnoreByDefault)
        } else if project_marker || composition.code > half {
            (Code, WriteHere)
        } else if composition.docs > half {
            (Canonical, ReadFirst)
        } else if composition.media > half {
            (Production, ReadOnDemand)
        } else if dot && composition.tracked && composition.data > half {
            (Tool, ReadOnDemand)
        } else {
            (Experiment, ReadOnDemand)
        };
        let mut id = path.to_ascii_lowercase();
        if !super::validate::slug(&id) || id == "_unzoned" {
            id = format!("dir-{}", hex::encode(path));
        }
        self.insert_inferred(
            id,
            Zone {
                label: path.into(),
                paths: vec![path.into()],
                role,
                agent_policy,
                ..Default::default()
            },
        );
    }

    fn insert_inferred(&mut self, mut id: String, zone: Zone) {
        while self.zones.contains_key(&id) {
            id.push('-');
        }
        self.zones.insert(id, zone);
    }
}
