use super::Repo;
use serde::Serialize;
use std::collections::BTreeMap;

#[derive(Debug, Serialize)]
pub struct LogicalFamily<'a> {
    pub id: &'a str,
    pub label: &'a str,
    pub key: &'a str,
    pub paths: Vec<&'a str>,
}

impl Repo {
    pub fn logical_families(&self) -> Vec<LogicalFamily<'_>> {
        let mut result = Vec::new();
        for family in &self.settings.config.families {
            let mut groups = BTreeMap::<_, Vec<_>>::new();
            for f in &self.files {
                if !f.private_key && !self.settings.is_metadata(&f.path)
                    && let Some(key) = family.pattern.0.captures(&f.path).and_then(|c| c.get(1))
                    && !key.is_empty()
                {
                    groups.entry(key.as_str()).or_default().push(f.path.as_ref());
                }
            }
            result.extend(groups.into_iter().filter(|(_, paths)| paths.len() > 1)
                .map(|(key, paths)| LogicalFamily { id: &family.id, label: &family.label, key, paths }));
        }
        result
    }
}
