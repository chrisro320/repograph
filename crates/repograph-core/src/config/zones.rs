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
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn longest_prefix_wins_by_segment() {
        let c: Config =
            toml::from_str("[zones.inner]\npaths=['docs/art']\n[zones.outer]\npaths=['docs']")
                .unwrap();
        assert_eq!(c.owner("docs/art/pic.png"), Some((0, "docs/art")));
        assert_eq!(c.owner("docs/artful/f.md"), Some((1, "docs")));
        assert_eq!(c.owner("doc"), None);
    }
}
