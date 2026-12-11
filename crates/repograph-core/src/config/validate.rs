use super::*;
use crate::paths::normalize;
use anyhow::{Context, Result, ensure};
use std::collections::{HashMap, HashSet};
pub(super) fn slug(id: &str) -> bool {
    !id.is_empty()
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"_-".contains(&b))
}
fn ids<'a>(key: &str, values: impl Iterator<Item = &'a str>, tree: bool) -> Result<()> {
    let mut seen = HashSet::new();
    for id in values {
        ensure!(
            if tree {
                id != "_none" && id.split('/').all(slug)
            } else {
                slug(id)
            },
            crate::tr!("config.validate.invalid_id", key = key, id = format_args!("{id:?}"))
        );
        ensure!(seen.insert(id), crate::tr!("config.validate.duplicate_id", key = key, id = format_args!("{id:?}")));
    }
    Ok(())
}
fn component(s: &str) -> bool {
    !s.is_empty() && !s.contains(['/', '\\', '\0']) && !matches!(s, "." | "..")
}
impl Config {
    pub(super) fn validate_layer(&self) -> Result<()> {
        ids("modules.groups", self.modules.groups.iter().map(|g| g.id.as_str()), false)?;
        ids("modules.rules", self.modules.rules.iter().map(|r| r.id.as_str()), false)?;
        let check = |label: &LocalizedText, paths: &[String]| -> Result<()> {
            ensure!(label.values().all(|value| !value.trim().is_empty()) && !paths.is_empty(), crate::tr!("config.validate.module_label_paths"));
            for p in paths {
                ensure!(!p.is_empty() && (p == "." || normalize(p)?.as_ref() == p), crate::tr!("config.validate.module_relative", p = p));
            }
            Ok(())
        };
        for group in self.modules.groups.iter().filter(|g| !g.paths.is_empty()) { check(&group.label, &group.paths)?; }
        for rule in &self.modules.rules {
            check(&rule.label, &rule.from)?;
            check(&rule.label, &rule.to)?;
        }
        ensure!(self.project.recommended_plugins.iter().all(|id| crate::plugins::valid_id(id)), crate::tr!("config.validate.project_plugin_ids"));
        ids("zones", self.zones.keys().map(String::as_str), false)?;
        ensure!(
            !self.zones.contains_key("_unzoned"),
            crate::tr!("config.validate.reserved_zone")
        );
        for scope in [Scope::Assets, Scope::Docs] {
            ids(
                &format!("taxonomy.{scope}"),
                self.taxonomy.nodes(scope).iter().map(|n| n.id.as_str()),
                true,
            )?;
        }
        ids(
            "taxonomy.tags",
            self.taxonomy.tags.iter().map(|n| n.id.as_str()),
            false,
        )?;
        ids("sets.roles", self.sets.roles.iter().map(|r| r.id.as_str()), false)?;
        for r in &self.sets.roles {
            ensure!(!crate::sets::kind_role(&r.id) && r.label.values().all(|value| !value.trim().is_empty()), crate::tr!("config.validate.set_role", id = r.id));
        }
        ids("units", self.units.iter().map(|u| u.id.as_str()), false)?;
        ids("families", self.families.iter().map(|f| f.id.as_str()), false)?;
        for family in &self.families {
            ensure!(family.pattern.0.captures_len() == 2, crate::tr!("config.validate.family_capture", id = family.id));
        }
        for ext in self.kinds.keys() {
            ensure!(component(ext) && !ext.contains('.') && *ext == ext.to_ascii_lowercase(),
                crate::tr!("config.validate.kind_extension", ext = ext));
        }
        for r in &self.references.resolvers {
            let valid = match r {
                Resolver::SidecarKey { sidecar, key, .. } =>
                    sidecar.strip_prefix("{path}").is_some_and(component) && !key.trim().is_empty(),
                Resolver::JsonAliases { file, pointer, base_pointer, suffixes } =>
                    component(file) && pointer.starts_with('/') && base_pointer.as_ref().is_none_or(|p| p.starts_with('/'))
                    && suffixes.iter().all(|s| !s.contains("..") && !s.contains('\\')),
                Resolver::ManifestName { file, pointer, .. } => component(file) && pointer.starts_with('/'),
                Resolver::FileStem { extension, .. } => component(extension) && !extension.contains('.'),
            };
            ensure!(valid, crate::tr!("config.validate.resolvers"));
        }
        for p in &self.references.patterns {
            for template in &p.probes {
                ensure!(template.matches("{path}").count() == 1 && crate::paths::normalize_pattern(template.trim_start_matches('/')).is_ok(),
                    crate::tr!("config.validate.reference_probe", path = "{path}", id = p.id));
            }
        }
        ids(
            "references.patterns",
            self.references.patterns.iter().map(|p| p.id.as_ref()),
            false,
        )?;
        let mut structure_ids = HashSet::new();
        for rule in &self.structure.paths {
            let id = &rule.id;
            ensure!(slug(id), crate::tr!("config.validate.structure_id", id = id));
            ensure!(structure_ids.insert(id), crate::tr!("config.validate.structure_duplicate", id = id));
            let glob = &rule.glob.pattern;
            ensure!(!glob.trim().is_empty() && crate::paths::normalize_pattern(glob).is_ok_and(|p| p == glob.as_str()),
                crate::tr!("config.validate.structure_glob", id = id));
            ensure!(rule.key.len() <= 4096 && rule.key.split('.').all(|part| !part.trim().is_empty()
                && part.trim() == part && (part == "*" || !part.contains(['*', '\0', '\r', '\n']))),
                crate::tr!("config.validate.structure_key", id = id));
            ensure!(rule.base.as_ref().is_none_or(|base| !base.trim().is_empty() && base.len() <= 4096 && normalize(base).is_ok()),
                crate::tr!("config.validate.structure_base", id = id));
        }
        ids(
            "review.fields",
            self.review.fields.iter().map(|f| f.id.as_str()),
            false,
        )?;
        for g in &self.scan.include {
            let p = &g.pattern;
            ensure!(!p.is_empty() && crate::paths::normalize_pattern(p).context("scan.include")?.as_ref() == p,
                crate::tr!("config.validate.scan_include", path = format_args!("{p:?}")));
        }
        for p in &self.scan.noise_files {
            globset::Glob::new(p).with_context(|| format!("scan.noise_files: {p}"))?;
        }
        for s in &self.cleanup.sidecars {
            ensure!(
                s.matches("{path}").count() + s.matches("{stem}").count() == 1
                    && !matches!(s.as_str(), "{path}" | "{stem}")
                    && crate::paths::normalize_pattern(s).context("cleanup.sidecars")?.as_ref() == s,
                crate::tr!("config.validate.cleanup_sidecar", path = "{path}", stem = "{stem}", s = s)
            );
        }
        if let Some(p) = &self.taxonomy.guide {
            normalize(p).context("taxonomy.guide")?;
        }
        for r in &self.references.roots {
            ensure!(
                !r.prefix.is_empty(),
                crate::tr!("config.validate.ref_prefix")
            );
            ensure!(
                component(&r.base.nearest_ancestor_with),
                crate::tr!("config.validate.ref_base")
            );
            for p in &r.probes {
                normalize(p).context("references.roots.try")?;
            }
        }
        for u in &self.units {
            ensure!(
                component(&u.manifest),
                crate::tr!("config.validate.unit_manifest", id = u.id)
            );
            for (key, v) in [("title", Some(&u.title)), ("status", u.status.as_ref())] {
                if let Some(v) = v {
                    ensure!(
                        v == "h1"
                            || v.strip_prefix("frontmatter:")
                                .is_some_and(|s| !s.trim().is_empty()),
                        crate::tr!("config.validate.unit_selector", id = u.id, key = key, value = format_args!("{v:?}"))
                    );
                }
            }
            ids(
                "units.groups",
                u.groups.iter().map(|g| g.id.as_str()),
                false,
            )?;
            for g in &u.groups {
                ensure!(g.id != "other", crate::tr!("config.validate.reserved_group"));
                ensure!(
                    g.under.is_some() || !g.status.is_empty(),
                    crate::tr!("config.validate.unit_group", id = g.id)
                );
                if let Some(p) = &g.under {
                    normalize(p).context("units.groups.under")?;
                }
                if let Some(rule) = &g.on_enter {
                    ensure!(
                        rule.move_to.is_some() || rule.set_status.is_some() || rule.set_checkbox.is_some(),
                        crate::tr!("config.validate.unit_enter", id = g.id)
                    );
                    if let Some(path) = &rule.move_to {
                        normalize(path).context("units.groups.on_enter.move_to")?;
                    }
                    let single_line = |s: &str| !s.trim().is_empty() && !s.contains(['\r', '\n', '\0']);
                    if let Some(value) = &rule.set_status {
                        ensure!(
                            single_line(value) && u.status.as_deref().and_then(|s| s.strip_prefix("frontmatter:"))
                                .is_some_and(|key| single_line(key) && key.trim() == key && !key.contains(':')),
                            crate::tr!("config.validate.unit_status", id = g.id)
                        );
                    }
                    if let Some(mark) = &rule.set_checkbox {
                        ensure!(
                            std::iter::once(&mark.label)
                                .chain(&mark.aliases)
                                .all(|s| single_line(s) && s.trim() == s),
                            crate::tr!("config.validate.unit_checkbox", id = g.id)
                        );
                    }
                }
            }
        }
        Ok(())
    }
    pub(super) fn validate_links(&mut self) -> Result<()> {
        let mut owners = HashMap::new();
        for g in &self.modules.groups {
            for p in &g.paths {
                ensure!(owners.insert(p.as_str(), &g.id).is_none_or(|id| id == &g.id), crate::tr!("config.validate.module_duplicate", p = p));
            }
        }
        for (&p, &id) in &owners {
            ensure!(!crate::paths::parents(p).map(|p| if p.is_empty() { "." } else { p })
                .any(|ancestor| owners.get(ancestor).is_some_and(|other| *other != id)), crate::tr!("config.validate.module_overlap", p = p));
        }
        for (scope, nodes) in [
            (Scope::Assets, &mut self.taxonomy.assets),
            (Scope::Docs, &mut self.taxonomy.docs),
        ] {
            let positions: HashMap<_, _> = nodes
                .iter()
                .enumerate()
                .map(|(i, n)| (n.id.as_str(), i))
                .collect();
            let mut needs_order = false;
            for (i, node) in nodes.iter().enumerate() {
                if let Some((parent, _)) = node.id.rsplit_once('/') {
                    let parent_pos = positions.get(parent).with_context(|| {
                        crate::tr!("config.validate.taxonomy_parent", scope = scope, parent = format_args!("{parent:?}"), id = format_args!("{:?}", node.id))
                    })?;
                    needs_order |= *parent_pos > i;
                }
            }
            if needs_order {
                nodes.sort_by_cached_key(|n| n.id.bytes().filter(|&b| b == b'/').count());
            }
        }
        for r in &self.taxonomy.rules {
            ensure!(
                self.taxonomy.known(r.scope, &r.category),
                crate::tr!("config.validate.taxonomy_rule", scope = r.scope, id = format_args!("{:?}", r.category))
            );
        }
        Ok(())
    }
    pub(super) fn validate(&mut self) -> Result<()> {
        for f in &mut self.review.fields {
            if f.protect_label.is_empty() {
                f.protect_label.clone_from(&f.label);
            }
        }
        for u in &mut self.units {
            for g in &mut u.groups {
                if let Some(p) = &mut g.under
                    && let std::borrow::Cow::Owned(n) = normalize(p)?
                {
                    *p = n;
                }
                if let Some(p) = g.on_enter.as_mut().and_then(|r| r.move_to.as_mut())
                    && let std::borrow::Cow::Owned(n) = normalize(p)?
                {
                    *p = n;
                }
            }
        }
        self.taxonomy
            .rules
            .sort_by_key(|r| std::cmp::Reverse(r.glob.pattern.len()));
        Ok(())
    }
}
