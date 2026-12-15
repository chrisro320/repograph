pub mod rehome;
use crate::{
    api::*,
    catalog::Edit,
    error::{conflict, invalid, missing},
    index::Index,
    paths::{below, name, parent},
    scan::Repo,
    sets,
};
use anyhow::{Context, Result};
use serde::Deserialize;
use std::{collections::HashSet, time::SystemTime};
use toml_edit::{ArrayOfTables, DocumentMut, Item, Table, TableLike, Value, value};

#[derive(Deserialize)]
pub struct TaxCreateInput {
    parent: Option<String>,
    label: String,
    #[serde(default)]
    note: String,
    #[serde(flatten)]
    selection: Selection,
}
#[derive(Deserialize)]
pub struct TaxPatchInput {
    label: Option<String>,
    note: Option<String>,
    #[serde(default)]
    parent: Change<Option<String>>,
}
#[derive(Deserialize, Default)]
pub struct Selection {
    #[serde(default)]
    paths: Vec<String>,
    #[serde(default)]
    sets: Vec<String>,
}
#[derive(Deserialize)]
pub struct MoveInput {
    pub category: Option<String>,
    #[serde(flatten)]
    pub selection: Selection,
}
pub enum Operation<'a> {
    Create(TaxCreateInput),
    Patch(&'a str, TaxPatchInput),
    Delete(&'a str),
}

pub fn move_selection(
    repo: &Repo,
    c: &mut CatalogFile,
    selection: &Selection,
    dest: &Option<String>,
) -> Result<Edit<usize>> {
    let cfg = &repo.settings.config;
    cfg.taxonomy
        .check_category(Scope::Assets, dest.as_deref())?;
    let mut seen = HashSet::new();
    let now = timestamp(SystemTime::now());
    let mut moved = 0;
    for path in selection.paths.iter().filter(|p| seen.insert(p.as_str())) {
        sets::require_media(repo, path)?;
        let meta = match c.assets.get_mut(path) {
            Some(meta) => meta,
            None if dest.is_none() => continue,
            None => c.assets.entry(path.clone()).or_default(),
        };
        let source = dest.as_ref().map(|_| CatalogSource::Human);
        let cleared = meta.suggestion.take().is_some();
        if cleared || meta.category != *dest || meta.category_source != source {
            meta.category.clone_from(dest);
            meta.category_source = source;
            meta.sha256 = Some(repo.live_hash(path)?);
            meta.updated_at.clone_from(&now);
            moved += 1;
        }
    }
    seen.clear();
    for id in selection.sets.iter().filter(|p| seen.insert(p.as_str())) {
        let set = c
            .sets
            .get_mut(id)
            .ok_or_else(|| invalid(crate::tr!("manage.set_missing", id = id)))?;
        let confirmed = set.info.state == SetState::Proposed
            && sets::confirm_members(repo, &mut c.assets, set, &now)?;
        let placed = set.info.category != *dest;
        set.info.category.clone_from(dest);
        let followed = sets::members_follow(&mut c.assets, set, &now);
        if !(placed || confirmed || followed) {
            continue;
        }
        set.info.updated_at.clone_from(&now);
        moved += 1;
    }
    Ok(Edit {
        changed: moved != 0,
        item: moved,
    })
}

struct Migration<'a> {
    from: &'a str,
    to: Option<String>,
    subtree: bool,
}
impl Migration<'_> {
    fn map(&self, id: &str) -> Option<Option<String>> {
        below(id, self.from).then(|| {
            self.to.as_ref().map(|to| {
                if self.subtree {
                    format!("{to}{}", &id[self.from.len()..])
                } else {
                    to.clone()
                }
            })
        })
    }
    fn category(&self, slot: &mut Option<String>) -> bool {
        if let Some(new) = slot.as_deref().and_then(|id| self.map(id)) {
            *slot = new;
            true
        } else {
            false
        }
    }
    fn catalog(&self, repo: &Repo, c: &mut CatalogFile) -> Result<bool> {
        let mut changed = false;
        let now = timestamp(SystemTime::now());
        for (path, meta) in &mut c.assets {
            let category = self.category(&mut meta.category);
            if category && meta.category.is_none() {
                meta.category_source = None;
            }
            let suggestion = meta
                .suggestion
                .as_mut()
                .is_some_and(|s| self.category(&mut s.category));
            if suggestion && self.to.is_none() {
                meta.suggestion = None;
            }
            if category || suggestion {
                if repo.file(path).is_some() {
                    meta.sha256 = Some(repo.live_hash(path)?);
                }
                meta.updated_at.clone_from(&now);
                changed = true;
            }
        }
        for set in c.sets.values_mut() {
            if self.category(&mut set.info.category) {
                set.info.updated_at.clone_from(&now);
                changed = true;
            }
        }
        for item in &mut c.planned {
            if self.category(&mut item.category) {
                item.updated_at.clone_from(&now);
                changed = true;
            }
        }
        Ok(changed)
    }
}

fn field<'a>(row: &'a Item, key: &str) -> Option<&'a str> {
    row.get(key)?.as_str()
}
fn set(row: &mut Item, key: &str, s: &str) {
    let table = row.as_table_like_mut().expect("taxonomy row");
    if let Some(old) = table.get_mut(key).and_then(Item::as_value_mut) {
        if old.as_str() != Some(s) {
            let mut new = Value::from(s);
            *new.decor_mut() = old.decor().clone();
            *old = new;
        }
    } else {
        table.insert(key, value(s));
    }
}

fn rows<T>(
    table: &mut dyn TableLike,
    key: &str,
    edit: impl FnOnce(&mut Vec<Item>) -> Result<T>,
) -> Result<T> {
    if !table.contains_key(key) {
        table.insert(key, Item::ArrayOfTables(ArrayOfTables::new()));
    }
    let slot = table.get_mut(key).expect("inserted");
    if let Some(array) = slot.as_array_mut() {
        let mut items: Vec<_> = (0..array.len())
            .rev()
            .map(|n| Item::Value(array.remove(n)))
            .collect();
        items.reverse();
        let result = edit(&mut items)?;
        for item in items {
            array.push_formatted(
                item.into_value()
                    .map_err(|_| invalid(crate::tr!("manage.invalid_taxonomy_format")))?,
            );
        }
        Ok(result)
    } else {
        let array = slot
            .as_array_of_tables_mut()
            .context("expected taxonomy tables")?;
        let mut items = std::mem::take(array).into_iter().map(Item::Table).collect();
        let result = edit(&mut items)?;
        *array = items
            .into_iter()
            .map(|r| r.into_table().expect("taxonomy table"))
            .collect();
        Ok(result)
    }
}
fn place(rows: &mut Vec<Item>, parent: Option<&str>, mut moved: Vec<Item>) {
    let at = parent
        .and_then(|p| {
            rows.iter()
                .rposition(|r| field(r, "id").is_some_and(|id| below(id, p)))
        })
        .map_or(rows.len(), |n| n + 1);
    let pos = at
        .checked_sub(1)
        .and_then(|n| rows[n].as_table()?.position())
        .unwrap_or(usize::MAX);
    for r in &mut moved {
        if let Some(t) = r.as_table_mut() {
            t.set_position(pos);
        }
    }
    rows.splice(at..at, moved);
}
fn joined(parent: Option<&str>, segment: &str) -> String {
    parent.map_or_else(|| segment.into(), |p| format!("{p}/{segment}"))
}
fn label(s: &str) -> Result<&str> {
    let s = s.trim();
    if s.is_empty() {
        Err(invalid(crate::tr!("manage.category_name_required")))
    } else {
        Ok(s)
    }
}
fn new_id(parent: Option<&str>, label: &str, exists: impl Fn(&str) -> bool) -> String {
    let mut slug = String::new();
    let mut separator = false;
    for b in label.bytes() {
        if b.is_ascii_alphanumeric() || b == b'_' {
            if separator {
                slug.push('-');
                separator = false;
            }
            slug.push(b.to_ascii_lowercase() as char);
        } else {
            separator = !slug.is_empty();
        }
    }
    if slug.is_empty() {
        slug = format!("cat-{}", hex::encode(&uuid::Uuid::new_v4().as_bytes()[..4]));
    }
    let base = joined(parent, &slug);
    if base != "_none" && !exists(&base) {
        return base;
    }
    (2..)
        .map(|n| format!("{base}-{n}"))
        .find(|id| !exists(id))
        .expect("unique slug")
}

#[derive(Clone, Deserialize, serde::Serialize)]
pub struct DraftEntry {
    pub key: String, pub parent: Option<String>, pub label: String, pub note: String, pub existing: Option<String>,
}
pub type AdoptedNodes = (String, Edit<(usize, Option<Index>)>);
pub fn adopt_nodes(index: &Index, text: &str, scope: Scope, entries: &[DraftEntry], snapshot: &[Node]) -> Result<AdoptedNodes> {
    let settings = &index.repo.settings;
    let (cfg, reusable) = settings.organization_edit(&index.repo.root,text)?;
    if !reusable || cfg.taxonomy.nodes(scope) != snapshot { return Err(conflict(crate::tr!("manage.category_draft_changed"))); }
    let mut doc: DocumentMut = text.parse()?;
    if !doc.contains_key("taxonomy") { let mut t = Table::new(); t.set_implicit(true); doc.insert("taxonomy",Item::Table(t)); }
    let table = doc["taxonomy"].as_table_like_mut().context("taxonomy table")?;
    let mut ids: std::collections::HashMap<&str,String> = Default::default();
    let mut used: HashSet<String> = snapshot.iter().map(|n| n.id.clone()).collect();
    let mut created = 0;
    rows(table,scope.as_str(),|nodes| {
        for n in entries {
            let parent = n.parent.as_deref().map(|key| ids.get(key).map(String::as_str).ok_or_else(|| invalid(crate::tr!("manage.parent_first")))).transpose()?;
            if n.key.trim().is_empty() || ids.contains_key(n.key.as_str()) { return Err(invalid(crate::tr!("manage.category_key_invalid"))); }
            let id = if let Some(id) = &n.existing {
                let old = snapshot.iter().find(|v|v.id == *id).ok_or_else(||invalid(crate::tr!("manage.original_category_missing")))?;
                if old.label.get() != n.label || old.note.get() != n.note || id.rsplit_once('/').map(|p|p.0) != parent { return Err(invalid(crate::tr!("manage.original_category_immutable"))); }
                id.clone()
            } else {
                let label = label(&n.label)?;
                let id = new_id(parent,label,|id|used.contains(id));
                let mut row = Item::Table(Table::new()); set(&mut row,"id",&id); set(&mut row,"label",label);
                if !n.note.is_empty() {set(&mut row,"note",&n.note);}
                place(nodes,parent,vec![row]); used.insert(id.clone()); created += 1; id
            };
            ids.insert(&n.key,id);
        }
        Ok(())
    })?;
    if created == 0 { return Ok((text.into(),Edit {item:(0,None),changed:false})); }
    let next = doc.to_string();
    let updated = index.edited_config(&next)?.ok_or_else(||conflict(crate::tr!("manage.settings_changed")))?;
    Ok((next,Edit {item:(created,Some(updated)),changed:false}))
}
pub struct TreeEdit {
    pub id: Option<String>,
    pub index: Option<Index>,
    pub rescan: bool,
}
pub fn edit(
    index: &Index,
    c: &mut CatalogFile,
    text: &str,
    scope: Scope,
    op: Operation<'_>,
) -> Result<(String, Edit<TreeEdit>)> {
    let repo = &index.repo;
    let tax = &repo.settings.config.taxonomy;
    if scope == Scope::Docs {
        let Operation::Create(input) = &op else {
            return Err(invalid(crate::tr!("manage.doc_category_add_only")));
        };
        if !input.selection.paths.is_empty() || !input.selection.sets.is_empty() {
            return Err(invalid(crate::tr!("manage.doc_category_no_assets")));
        }
    }
    let mut doc: DocumentMut = text.parse()?;
    if !doc.contains_key("taxonomy") {
        let mut t = Table::new();
        t.set_implicit(true);
        doc.insert("taxonomy", Item::Table(t));
    }
    let table = doc["taxonomy"]
        .as_table_like_mut()
        .context("expected taxonomy table")?;
    let mut migration = None;
    let id = rows(table, scope.as_str(), |entries| {
        let working = |id: &str| -> Result<usize> {
            if !tax.known(scope, id) {
                return Err(missing(crate::tr!("manage.category_missing", id = id)));
            }
            entries
                .iter()
                .position(|row| field(row, "id") == Some(id))
                .ok_or_else(|| conflict(crate::tr!("manage.pack_category_immutable")))
        };
        let pick_parent = |p: Option<&str>| tax.check_category(scope, p);
        match &op {
            Operation::Create(input) => {
                let p = input.parent.as_deref();
                pick_parent(p)?;
                let label = label(&input.label)?;
                let id = new_id(p, label, |id| tax.known(scope, id));
                let mut row = Item::Table(Table::new());
                set(&mut row, "id", &id);
                set(&mut row, "label", label);
                if !input.note.is_empty() {
                    set(&mut row, "note", &input.note);
                }
                place(entries, p, vec![row]);
                Ok(Some(id))
            }
            Operation::Patch(id, patch) => {
                let n = working(id)?;
                if let Some(s) = &patch.label {
                    set(&mut entries[n], "label", label(s)?);
                }
                if let Some(s) = &patch.note
                    && s != field(&entries[n], "note").unwrap_or("")
                {
                    set(&mut entries[n], "note", s);
                }
                let Change::Set(p) = &patch.parent else {
                    return Ok(Some((*id).into()));
                };
                let p = p.as_deref();
                pick_parent(p)?;
                if p.is_some_and(|p| below(p, id)) {
                    return Err(invalid(crate::tr!("manage.category_cycle")));
                }
                let new = joined(p, name(id));
                if new == *id {
                    return Ok(Some(new));
                }
                if tax.known(scope, &new) || new == "_none" {
                    return Err(conflict(crate::tr!("manage.category_duplicate")));
                }
                let m = Migration {
                    from: id,
                    to: Some(new.clone()),
                    subtree: true,
                };
                let mut moved = Vec::new();
                entries.retain_mut(|row| {
                    if let Some(Some(dest)) = field(row, "id").and_then(|s| m.map(s)) {
                        set(row, "id", &dest);
                        moved.push(std::mem::take(row));
                        false
                    } else {
                        true
                    }
                });
                place(entries, p, moved);
                migration = Some(m);
                Ok(Some(new))
            }
            Operation::Delete(id) => {
                working(id)?;
                entries.retain(|row| !field(row, "id").is_some_and(|s| below(s, id)));
                let p = parent(id);
                let to = (!p.is_empty()).then(|| p.to_owned());
                migration = Some(Migration {
                    from: id,
                    to: to.clone(),
                    subtree: false,
                });
                Ok(to)
            }
        }
    })?;
    if let Some(m) = &migration
        && table.contains_key("rules")
    {
        rows(table, "rules", |rules| {
            rules.retain_mut(|r| {
                if field(r, "scope") == Some(scope.as_str())
                    && let Some(to) = field(r, "category").and_then(|s| m.map(s))
                {
                    if let Some(to) = to {
                        set(r, "category", &to)
                    } else {
                        return false;
                    }
                }
                true
            });
            Ok(())
        })?;
    }
    let next = doc.to_string();
    let mut rescan = false;
    let updated = if next == text {
        None
    } else {
        let (cfg, reusable) = repo
            .settings
            .organization_edit(&repo.root, &next)
            .map_err(|e| conflict(crate::tr!("manage.edit_category_failed", error = format!("{e:#}"))))?;
        if let Some(m) = &migration
            && cfg.taxonomy.nodes(scope).iter().any(|n| below(&n.id, m.from))
        {
            return Err(conflict(crate::tr!("manage.pack_branch_immutable")));
        }
        rescan = !reusable;
        Some(index.with_organization(cfg, &next))
    };
    let changed = match &op {
        Operation::Create(_) if scope == Scope::Docs => false,
        Operation::Create(input) => {
            move_selection(
                &updated.as_ref().unwrap_or(index).repo,
                c,
                &input.selection,
                &id,
            )?
            .changed
        }
        _ => migration.map_or(Ok(false), |m| m.catalog(repo, c))?,
    };
    Ok((
        next,
        Edit {
            item: TreeEdit { id, index: updated, rescan },
            changed,
        },
    ))
}

pub fn set_key_docs(index: &Index, text: &str, paths: &[String]) -> Result<(String, Edit<Vec<String>>)> {
    const LIMIT: usize = 24;
    let repo = &index.repo;
    let configured = &repo.settings.config.project.key_docs;
    let mut list: Vec<String> = Vec::new();
    for path in paths.iter().map(|p| p.trim()) {
        if path.is_empty() || list.iter().any(|kept| kept == path) {
            continue;
        }
        if repo.file(path).is_none() && !configured.iter().any(|kept| kept == path) {
            return Err(invalid(crate::tr!("manage.file_missing", path = path)));
        }
        list.push(path.to_owned());
    }
    if list.len() > LIMIT {
        return Err(invalid(crate::tr!("manage.key_doc_limit", limit = LIMIT)));
    }
    let mut doc: DocumentMut = text.parse()?;
    if !doc.contains_key("project") {
        doc.insert("project", Item::Table(Table::new()));
    }
    let project = doc["project"]
        .as_table_like_mut()
        .context("expected project table")?;
    project.insert("key_docs", value(list.iter().map(String::as_str).collect::<toml_edit::Array>()));
    let next = doc.to_string();
    if next != text {
        repo.settings
            .edited_taxonomy(&repo.root, &next)
            .map_err(|e| conflict(crate::tr!("manage.key_doc_edit_failed", error = format!("{e:#}"))))?;
    }
    Ok((next, Edit { item: list, changed: false }))
}

pub fn include_in_scan(index: &Index, text: &str, path: &str) -> Result<(String, Edit<Vec<String>>)> {
    let repo = &index.repo;
    let path = path.trim();
    if !repo.ignored_dirs.iter().any(|d| &*d.path == path) {
        return Err(invalid(crate::tr!("manage.not_excluded", path = path)));
    }
    let mut doc: DocumentMut = text.parse()?;
    if !doc.contains_key("scan") {
        doc.insert("scan", Item::Table(Table::new()));
    }
    let scan = doc["scan"].as_table_like_mut().context("expected scan table")?;
    let mut list: Vec<String> = scan
        .get("include")
        .and_then(Item::as_array)
        .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect())
        .unwrap_or_default();
    if !list.iter().any(|kept| kept == path) {
        list.push(path.to_owned());
    }
    scan.insert("include", value(list.iter().map(String::as_str).collect::<toml_edit::Array>()));
    let next = doc.to_string();
    if next != text {
        repo.settings
            .edited_taxonomy(&repo.root, &next)
            .map_err(|e| conflict(crate::tr!("manage.scan_include_failed", path = path, error = format!("{e:#}"))))?;
    }
    Ok((next, Edit { item: list, changed: false }))
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ModuleGroupInput {
    pub id: Option<String>,
    pub label: String,
    pub paths: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BoundaryRuleInput {
    pub id: Option<String>,
    pub label: Option<String>,
    pub from: Vec<String>,
    pub to: Vec<String>,
    pub enabled: Option<bool>,
}

pub enum ModuleEdit {
    Group(ModuleGroupInput),
    Rule(BoundaryRuleInput),
    DeleteGroup(String),
    DeleteRule(String),
}

fn module_id(id: Option<String>, prefix: char) -> String {
    id.unwrap_or_else(|| format!("{prefix}-{}", hex::encode(&uuid::Uuid::new_v4().as_bytes()[..4])))
}
fn indexed_paths(repo: &Repo, paths: Vec<String>) -> Result<Vec<String>> {
    let mut paths: Vec<String> = paths
        .into_iter()
        .map(|p| {
            let path = crate::paths::normalize(&p)?;
            if p.is_empty() || (repo.file(&path).is_none() && !repo.dirs.contains_key(path.as_ref())) {
                return Err(invalid(crate::tr!("manage.indexed_path_missing", path = p)));
            }
            Ok(if path.is_empty() { ".".into() } else { path.into_owned() })
        })
        .collect::<Result<_>>()?;
    paths.sort_unstable();
    paths.dedup();
    if paths.is_empty() {
        return Err(invalid(crate::tr!("manage.path_required")));
    }
    Ok(paths)
}

fn module_path(p: &str) -> &str {
    if p == "." { "" } else { p }
}
fn remaining_paths(repo: &Repo, old: &[String], selected: &[String]) -> Option<Vec<String>> {
    let selected = || selected.iter().map(|p| module_path(p));
    if !old.iter().any(|p| selected().any(|s| below(s,module_path(p)) || below(module_path(p),s))) {
        return None;
    }
    let mut result = std::collections::BTreeSet::new();
    let split: HashSet<_> = selected().flat_map(crate::paths::parents).collect();
    for p in old {
        let base = module_path(p);
        if selected().any(|s| below(base, s)) {
            continue;
        }
        if !split.contains(base) {
            result.insert(p.clone());
            continue;
        }
        for path in repo.files.iter().map(|f| f.path.as_ref()).chain(repo.dirs.keys().map(|p| p.as_ref())) {
            if !path.is_empty() && below(path,base) && split.contains(parent(path))
                && !split.contains(path) && !selected().any(|s| below(path,s))
            {
                result.insert(path.into());
            }
        }
    }
    Some(result.into_iter().collect())
}

fn put_module_row(list: &mut Vec<Item>, id: &str, row: Option<Table>) {
    if let Some(pos) = list.iter().position(|r| field(r, "id") == Some(id)) {
        if let Some(row) = row {
            list[pos] = Item::Table(row);
        } else {
            list.remove(pos);
        }
    } else if let Some(row) = row {
        list.push(Item::Table(row));
    }
}
fn named_row(id: &str, label: &crate::i18n::LocalizedText) -> Table {
    let mut row = Table::new();
    row["id"] = value(id);
    row["label"] = match label.source_value() {
        toml::Value::String(text) => value(text),
        toml::Value::Table(entries) => {
            let mut translations = toml_edit::InlineTable::new();
            for (locale, text) in entries {
                if let toml::Value::String(text) = text {
                    translations.insert(&locale, Value::from(text));
                }
            }
            Item::Value(Value::InlineTable(translations))
        }
        _ => unreachable!("localized text contains only strings"),
    };
    row
}
fn path_array(paths: &[String]) -> Item {
    value(paths.iter().map(String::as_str).collect::<toml_edit::Array>())
}
fn group_row(id: &str, label: &crate::i18n::LocalizedText, paths: &[String], inherited: bool) -> Option<Table> {
    if paths.is_empty() && !inherited {
        return None;
    }
    let mut row = named_row(id, label);
    row["paths"] = path_array(paths);
    Some(row)
}
fn rule_row(rule: &crate::config::BoundaryRule) -> Table {
    let stored = crate::i18n::LocalizedText::from(rule.stored_label());
    let label = if rule.stored_label() == crate::config::DEFAULT_BOUNDARY_LABEL { &stored } else { &rule.label };
    let mut row = named_row(&rule.id, label);
    row["from"] = path_array(&rule.from);
    row["to"] = path_array(&rule.to);
    row["enabled"] = value(rule.enabled);
    row
}

pub struct ModuleUpdate {
    pub item: serde_json::Value,
    pub index: Option<Index>,
}

pub fn edit_module(index: &Index, text: &str, op: ModuleEdit) -> Result<(String, Edit<ModuleUpdate>)> {
    let repo = &index.repo;
    let mut doc: DocumentMut = text.parse()?;
    if !doc.contains_key("modules") {
        doc.insert("modules", Item::Table(Table::new()));
    }
    let table = doc["modules"].as_table_like_mut().context("expected modules table")?;
    let current = repo.settings.edited_config(&repo.root, text)?;
    let cfg = &current.modules;
    let item = match op {
        ModuleEdit::Group(input) => {
            let id = module_id(input.id, 'g');
            let label = input.label.trim();
            if label.is_empty() {
                return Err(invalid(crate::tr!("manage.module_name_required")));
            }
            let paths = indexed_paths(repo, input.paths)?;
            let label = crate::i18n::LocalizedText::from(label);
            rows(table, "groups", |list| {
                for g in cfg.groups.iter().filter(|g| g.id != id) {
                    if let Some(kept) = remaining_paths(repo, &g.paths, &paths) {
                        put_module_row(
                            list,
                            &g.id,
                            group_row(&g.id, &g.label, &kept, cfg.pack_groups.contains(&g.id)),
                        );
                    }
                }
                put_module_row(list, &id, group_row(&id, &label, &paths, false));
                Ok(())
            })?;
            serde_json::json!({"id":id})
        }
        ModuleEdit::Rule(input) => {
            let id = module_id(input.id, 'r');
            let from = indexed_paths(repo, input.from)?;
            let to = indexed_paths(repo, input.to)?;
            let old = cfg.rules.iter().find(|r| r.id == id);
            let label = input.label.map(|label| crate::i18n::LocalizedText::from(label.trim().to_owned()))
                .or_else(|| old.map(|r| {
                    if r.stored_label() == crate::config::DEFAULT_BOUNDARY_LABEL {
                        crate::config::DEFAULT_BOUNDARY_LABEL.into()
                    } else {
                        r.label.clone()
                    }
                }))
                .unwrap_or_else(|| crate::config::DEFAULT_BOUNDARY_LABEL.into());
            if label.get().trim().is_empty() {
                return Err(invalid(crate::tr!("manage.rule_name_required")));
            }
            let mut rule = crate::config::BoundaryRule {
                id,
                label,
                from,
                to,
                enabled: input.enabled.unwrap_or_else(|| old.is_none_or(|r| r.enabled)),
                source: "project".into(),
            };
            rows(table, "rules", |list| {
                put_module_row(list, &rule.id, Some(rule_row(&rule)));
                Ok(())
            })?;
            rule.resolve_label();
            serde_json::to_value(rule)?
        }
        ModuleEdit::DeleteGroup(id) => {
            let group =
                cfg.groups.iter().find(|g| g.id == id).ok_or_else(|| missing(crate::tr!("manage.module_missing")))?;
            rows(table, "groups", |list| {
                put_module_row(list, &id, group_row(&id, &group.label, &[], cfg.pack_groups.contains(&id)));
                Ok(())
            })?;
            serde_json::Value::Null
        }
        ModuleEdit::DeleteRule(id) => {
            let rule =
                cfg.rules.iter().find(|r| r.id == id).ok_or_else(|| missing(crate::tr!("manage.rule_missing")))?;
            let disabled = cfg.pack_rules.contains(&id).then(|| {
                let mut row = rule_row(rule);
                row["enabled"] = value(false);
                row
            });
            rows(table, "rules", |list| {
                put_module_row(list, &id, disabled);
                Ok(())
            })?;
            serde_json::Value::Null
        }
    };
    let next = doc.to_string();
    let snapshot = index.edited_config(&next).map_err(|e| invalid(crate::tr!("manage.module_save_failed", error = format!("{e:#}"))))?;
    Ok((next, Edit { item: ModuleUpdate { item, index: snapshot }, changed: false }))
}
