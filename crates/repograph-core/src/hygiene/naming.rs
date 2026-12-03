use crate::{api::NamingViolation, paths::name, scan::Repo};
pub(super) fn naming(repo: &Repo) -> Vec<NamingViolation> {
    repo.files
        .iter()
        .filter_map(|f| {
            let (id, z) = repo.zone(f.zone)?;
            let rule = z.naming_rule.as_ref()?;
            (!rule.0.is_match(name(&f.path))).then(|| NamingViolation {
                path: f.path.clone(),
                zone: id.into(),
                rule: rule.0.as_str().into(),
            })
        })
        .collect()
}
