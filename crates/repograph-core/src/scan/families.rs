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

impl crate::config::Family {
    pub(crate) fn key<'a>(&self, path: &'a str) -> Option<&'a str> {
        self.pattern.0.captures(path)?.get(1).map(|m| m.as_str()).filter(|s| !s.is_empty())
    }
}

impl Repo {
    pub fn logical_families(&self) -> Vec<LogicalFamily<'_>> {
        let mut result = Vec::new();
        for family in &self.settings.config.families {
            let mut groups = BTreeMap::<_, Vec<_>>::new();
            for f in &self.files {
                if !f.private_key && !self.settings.is_metadata(&f.path)
                    && let Some(key) = family.key(&f.path)
                {
                    groups.entry(key).or_default().push(f.path.as_ref());
                }
            }
            result.extend(groups.into_iter().filter(|(_, paths)| paths.len() > 1)
                .map(|(key, paths)| LogicalFamily { id: &family.id, label: family.label.get(), key, paths }));
        }
        result
    }
}
