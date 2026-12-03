use super::*;
impl Config {
    pub fn owner(&self, path: &str) -> Option<(usize, &str)> {
        let mut best: Option<(usize, &str)> = None;
        for (i, z) in self.zones.values().enumerate() {
            for p in &z.paths {
                if below(path, p) && best.is_none_or(|(_, prev)| p.len() > prev.len()) {
                    best = Some((i, p));
                }
            }
        }
        best
    }
    pub fn category(&self, path: &str) -> Option<&str> {
        self.assets
            .category_rules
            .iter()
            .filter(|r| below(path, &r.prefix))
            .max_by_key(|r| r.prefix.len())
            .map(|r| r.category.as_str())
    }
    pub fn doc_group(&self, path: &str) -> DocGroup {
        if let Some(d) = &self.docs {
            [
                (DocGroup::Canonical, &d.canonical),
                (DocGroup::Spec, &d.spec),
                (DocGroup::Proposal, &d.proposal),
                (DocGroup::Archive, &d.archive),
            ]
            .into_iter()
            .flat_map(|(group, ps)| {
                ps.iter()
                    .filter(move |p| below(path, p))
                    .map(move |p| (p.len(), group))
            })
            .max_by_key(|(len, _)| *len)
            .map_or(DocGroup::Other, |(_, group)| group)
        } else if self.project.key_docs.iter().any(|p| p == path)
            || (!path.contains('/')
                && std::path::Path::new(path)
                    .extension()
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("md")))
        {
            DocGroup::Canonical
        } else {
            let has = |names: &[&str]| {
                path.split('/')
                    .any(|p| names.iter().any(|n| p.eq_ignore_ascii_case(n)))
            };
            if has(&["archive"]) {
                DocGroup::Archive
            } else if has(&["proposal", "proposals", "brief", "briefs", "rfc"]) {
                DocGroup::Proposal
            } else if has(&["spec", "specs", "gdd", "design"]) {
                DocGroup::Spec
            } else {
                DocGroup::Other
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn longest_prefix_wins_by_segment_for_all_rules() {
        let c: Config = toml::from_str("[zones.inner]\npaths=['docs/art']\n[zones.outer]\npaths=['docs']\n[docs]\nspec=['docs']\ncanonical=['docs/art']\n[assets]\ncategory_rules=[{prefix='docs/art',category='art'},{prefix='docs',category='doc'}]").unwrap();
        assert_eq!(c.owner("docs/art/pic.png"), Some((0, "docs/art")));
        assert_eq!(c.owner("docs/artful/f.md"), Some((1, "docs")));
        assert_eq!(c.owner("doc"), None);
        assert_eq!(c.doc_group("docs/art/index.md"), DocGroup::Canonical);
        assert_eq!(c.category("docs/art/pic.png"), Some("art"));
        assert_eq!(
            Config::default().doc_group("docs/archive/gdd/x.md"),
            DocGroup::Archive
        );
    }
}
