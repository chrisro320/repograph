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
            "{key}: invalid id {id:?}"
        );
        ensure!(seen.insert(id), "{key}: duplicate id {id:?}");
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
        let check = |label: &str, paths: &[String]| -> Result<()> {
            ensure!(!label.trim().is_empty() && !paths.is_empty(), "請填寫模組名稱並選擇至少一個路徑。");
            for p in paths {
                ensure!(!p.is_empty() && (p == "." || normalize(p)?.as_ref() == p), "模組路徑必須是專案相對路徑：{p}");
            }
            Ok(())
        };
        for group in self.modules.groups.iter().filter(|g| !g.paths.is_empty()) { check(&group.label, &group.paths)?; }
        for rule in &self.modules.rules {
            check(&rule.label, &rule.from)?;
            check(&rule.label, &rule.to)?;
        }
        ensure!(self.project.recommended_plugins.iter().all(|id| crate::plugins::valid_id(id)), "專案只能推薦外掛識別碼，不能填入路徑或命令。");
        ids("zones", self.zones.keys().map(String::as_str), false)?;
        ensure!(
            !self.zones.contains_key("_unzoned"),
            "zones._unzoned is reserved"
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
            ensure!(!crate::sets::kind_role(&r.id) && !r.label.trim().is_empty(), "素材組角色需使用獨立識別碼與非空白名稱：{}", r.id);
        }
        ids("units", self.units.iter().map(|u| u.id.as_str()), false)?;
        ids("families", self.families.iter().map(|f| f.id.as_str()), false)?;
        for family in &self.families {
            ensure!(family.pattern.0.captures_len() == 2, "家族「{}」的樣式必須用一組括號擷取群組名稱。", family.id);
        }
        for ext in self.kinds.keys() {
            ensure!(component(ext) && !ext.contains('.') && *ext == ext.to_ascii_lowercase(),
                "請在 kinds 使用不含點的小寫副檔名：「{ext}」。");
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
            ensure!(valid, "請檢查 references.resolvers 的檔名、索引欄位或附屬檔樣式。");
        }
        for p in &self.references.patterns {
            for template in &p.probes {
                ensure!(template.matches("{path}").count() == 1 && normalize(template.trim_start_matches('/')).is_ok(),
                    "引用樣式「{}」的 try 必須含單一 {{path}}，且不能超出專案。", p.id);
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
            ensure!(slug(id), "structure.paths.id「{id}」只能使用小寫英文、數字、底線與連字號。");
            ensure!(structure_ids.insert(id), "structure.paths.id「{id}」重複。");
            let glob = &rule.glob.pattern;
            ensure!(!glob.trim().is_empty() && crate::paths::normalize_pattern(glob).is_ok_and(|p| p == glob.as_str()),
                "結構路徑規則「{id}」的 glob 必須是正規化的專案相對檔案樣式。");
            ensure!(rule.key.len() <= 4096 && rule.key.split('.').all(|part| !part.trim().is_empty()
                && part.trim() == part && (part == "*" || !part.contains(['*', '\0', '\r', '\n']))),
                "結構路徑規則「{id}」的 key 必須是以點分隔的非空欄位，萬用字元請使用獨立的 *。");
            ensure!(rule.base.as_ref().is_none_or(|base| !base.trim().is_empty() && base.len() <= 4096 && normalize(base).is_ok()),
                "結構路徑規則「{id}」的 base 必須是專案內的相對目錄，根目錄請使用「.」。");
        }
        ids(
            "review.fields",
            self.review.fields.iter().map(|f| f.id.as_str()),
            false,
        )?;
        for g in &self.scan.include {
            let p = &g.pattern;
            ensure!(!p.is_empty() && crate::paths::normalize_pattern(p).context("scan.include")?.as_ref() == p,
                "scan.include: expected a normalized repo-relative path or glob: {p:?}");
        }
        for p in &self.scan.noise_files {
            globset::Glob::new(p).with_context(|| format!("scan.noise_files: {p}"))?;
        }
        for s in &self.cleanup.sidecars {
            ensure!(
                s.matches("{path}").count() + s.matches("{stem}").count() == 1
                    && !matches!(s.as_str(), "{path}" | "{stem}")
                    && normalize(s).context("cleanup.sidecars")?.as_ref() == s,
                "cleanup.sidecars：請指定含單一 {{path}} 或 {{stem}} 的附屬檔樣式：「{s}」。"
            );
        }
        if let Some(p) = &self.taxonomy.guide {
            normalize(p).context("taxonomy.guide")?;
        }
        for r in &self.references.roots {
            ensure!(
                !r.prefix.is_empty(),
                "references.roots.prefix cannot be empty"
            );
            ensure!(
                component(&r.base.nearest_ancestor_with),
                "references.roots.base.nearest_ancestor_with must be a file name"
            );
            for p in &r.probes {
                normalize(p).context("references.roots.try")?;
            }
        }
        for u in &self.units {
            ensure!(
                component(&u.manifest),
                "units.{}.manifest must be a filename",
                u.id
            );
            for (key, v) in [("title", Some(&u.title)), ("status", u.status.as_ref())] {
                if let Some(v) = v {
                    ensure!(
                        v == "h1"
                            || v.strip_prefix("frontmatter:")
                                .is_some_and(|s| !s.trim().is_empty()),
                        "units.{}.{key}: invalid selector {v:?}",
                        u.id
                    );
                }
            }
            ids(
                "units.groups",
                u.groups.iter().map(|g| g.id.as_str()),
                false,
            )?;
            for g in &u.groups {
                ensure!(g.id != "other", "units.groups: other is reserved");
                ensure!(
                    g.under.is_some() || !g.status.is_empty(),
                    "units.groups.{}: expected under or status",
                    g.id
                );
                if let Some(p) = &g.under {
                    normalize(p).context("units.groups.under")?;
                }
                if let Some(rule) = &g.on_enter {
                    ensure!(
                        rule.move_to.is_some() || rule.set_status.is_some() || rule.set_checkbox.is_some(),
                        "units.groups.{}.on_enter: expected a move or manifest edit", g.id
                    );
                    if let Some(path) = &rule.move_to {
                        normalize(path).context("units.groups.on_enter.move_to")?;
                    }
                    let single_line = |s: &str| !s.trim().is_empty() && !s.contains(['\r', '\n', '\0']);
                    if let Some(value) = &rule.set_status {
                        ensure!(
                            single_line(value) && u.status.as_deref().and_then(|s| s.strip_prefix("frontmatter:"))
                                .is_some_and(|key| single_line(key) && key.trim() == key && !key.contains(':')),
                            "units.groups.{}.on_enter.set_status needs a frontmatter field and a single-line value", g.id
                        );
                    }
                    if let Some(mark) = &rule.set_checkbox {
                        ensure!(
                            std::iter::once(&mark.label)
                                .chain(&mark.aliases)
                                .all(|s| single_line(s) && s.trim() == s),
                            "units.groups.{}.on_enter.set_checkbox: expected a single-line label", g.id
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
                ensure!(owners.insert(p.as_str(), &g.id).is_none_or(|id| id == &g.id), "模組路徑重複：{p}");
            }
        }
        for (&p, &id) in &owners {
            ensure!(!crate::paths::parents(p).map(|p| if p.is_empty() { "." } else { p })
                .any(|ancestor| owners.get(ancestor).is_some_and(|other| *other != id)), "模組路徑重疊：{p}");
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
                        format!(
                            "taxonomy.{scope}: missing parent {parent:?} of {:?}",
                            node.id
                        )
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
                "taxonomy.rules.category: unknown {} node {:?}",
                r.scope,
                r.category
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
