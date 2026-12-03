use super::*;
impl Config {
    pub(crate) fn infer_zones<'a>(
        &mut self,
        files: impl Iterator<Item = &'a str>,
        dirs: impl Iterator<Item = (&'a str, usize, usize)>,
        contains: impl Fn(&str) -> bool,
    ) {
        self.zones.insert(
            "root".into(),
            Zone {
                label: "Root files".into(),
                paths: files
                    .filter(|p| !p.contains('/'))
                    .map(str::to_owned)
                    .collect(),
                role: ZoneRole::Canonical,
                agent_policy: AgentPolicy::ReadFirst,
                ..Default::default()
            },
        );
        for (p, media, total) in dirs.filter(|(p, _, _)| !p.is_empty() && !p.contains('/')) {
            let marker = self
                .infer
                .code_markers
                .iter()
                .any(|n| contains(&format!("{p}/{n}")));
            self.infer_dir(p, marker, media > total / 2);
        }
    }
    fn infer_dir(&mut self, path: &str, project_marker: bool, media_majority: bool) {
        use AgentPolicy::*;
        use ZoneRole::*;
        let (role, agent_policy) = match path.to_ascii_lowercase().as_str() {
            "docs" | "doc" => (Canonical, ReadFirst),
            "old" => (Archive, IgnoreByDefault),
            n if n.starts_with("archive") => (Archive, IgnoreByDefault),
            n if self
                .infer
                .ephemeral_dirs
                .iter()
                .any(|p| p.eq_ignore_ascii_case(n)) =>
            {
                (Ephemeral, IgnoreByDefault)
            }
            "tools" | "scripts" | "bin" => (Tool, ReadOnDemand),
            "src" | "app" | "lib" | "packages" => (Code, WriteHere),
            _ if project_marker => (Code, WriteHere),
            _ if media_majority => (Production, ReadOnDemand),
            _ => (Experiment, ReadOnDemand),
        };
        let mut id = path.to_ascii_lowercase();
        if !super::validate::slug(&id) || id == "_unzoned" {
            id = format!("dir-{}", hex::encode(path));
        }
        while self.zones.contains_key(&id) {
            id.push('-');
        }
        self.zones.insert(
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
}
