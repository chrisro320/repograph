pub mod rehome;
use crate::{
    api::*,
    catalog::Edit,
    config::TaxonomyConfig,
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
            .ok_or_else(|| invalid(format!("找不到素材組 {id}，請重新整理後再試。")))?;
        let confirmed = set.info.state == SetState::Proposed
            && sets::confirm_members(repo, &mut c.assets, set, &now)?;
        if set.info.category == *dest && !confirmed {
            continue;
        }
        set.info.category.clone_from(dest);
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
                    .map_err(|_| invalid("設定檔裡的類別格式不正確，請檢查 repograph.toml。"))?,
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
        Err(invalid("請填寫類別名稱。"))
    } else {
        Ok(s)
    }
}
fn new_id(tax: &TaxonomyConfig, scope: Scope, parent: Option<&str>, label: &str) -> String {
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
    if base != "_none" && !tax.known(scope, &base) {
        return base;
    }
    (2..)
        .map(|n| format!("{base}-{n}"))
        .find(|id| !tax.known(scope, id))
        .expect("unique slug")
}

pub struct TreeEdit {
    pub id: Option<String>,
    pub index: Option<Index>,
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
            return Err(invalid("文件類別目前只能新增，改名或刪除請直接編輯設定檔。"));
        };
        if !input.selection.paths.is_empty() || !input.selection.sets.is_empty() {
            return Err(invalid("新增文件類別時不能同時搬移素材。"));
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
                return Err(missing(format!("找不到類別「{id}」，可能已被移動或刪除，請重新整理後再試。")));
            }
            entries
                .iter()
                .position(|row| field(row, "id") == Some(id))
                .ok_or_else(|| conflict("此類別來自設定套件，不能在專案裡修改"))
        };
        let pick_parent = |p: Option<&str>| tax.check_category(scope, p);
        match &op {
            Operation::Create(input) => {
                let p = input.parent.as_deref();
                pick_parent(p)?;
                let label = label(&input.label)?;
                let id = new_id(tax, scope, p, label);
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
                    return Err(invalid("不能把類別搬進它自己或它的子類別。"));
                }
                let new = joined(p, name(id));
                if new == *id {
                    return Ok(Some(new));
                }
                if tax.known(scope, &new) || new == "_none" {
                    return Err(conflict("目的地已有相同的類別代號"));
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
    let updated = if next == text {
        None
    } else {
        let cfg = repo
            .settings
            .edited_taxonomy(&repo.root, &next)
            .map_err(|e| conflict(format!("無法修改設定檔中的類別：{e:#}")))?;
        if let Some(m) = &migration
            && cfg.nodes(scope).iter().any(|n| below(&n.id, m.from))
        {
            return Err(conflict("此分支含有來自設定套件的類別，不能整支搬移或刪除"));
        }
        Some(index.with_taxonomy(cfg))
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
            item: TreeEdit { id, index: updated },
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
            return Err(invalid(format!("找不到檔案「{path}」，請重新整理後再選一次。")));
        }
        list.push(path.to_owned());
    }
    if list.len() > LIMIT {
        return Err(invalid(format!("核心文件最多 {LIMIT} 份。")));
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
            .map_err(|e| conflict(format!("無法修改設定檔中的核心文件：{e:#}")))?;
    }
    Ok((next, Edit { item: list, changed: false }))
}

pub fn include_in_scan(index: &Index, text: &str, path: &str) -> Result<(String, Edit<Vec<String>>)> {
    let repo = &index.repo;
    let path = path.trim();
    if !repo.ignored_dirs.iter().any(|d| &*d.path == path) {
        return Err(invalid(format!("「{path}」目前沒有被略過，請重新整理後再試。")));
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
            .map_err(|e| conflict(format!("無法把「{path}」加入掃描範圍：{e:#}")))?;
    }
    Ok((next, Edit { item: list, changed: false }))
}
