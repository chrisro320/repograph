use crate::{error::ok, plugins::runtime::{Grant, Staged}, state::App};
use anyhow::Result;
use axum::response::Response;
use repograph_core::{cleanup::TxKind, plugins::Point};
use serde::Serialize;
use similar::TextDiff;
use std::{fs, path::Path, sync::Mutex, time::{Duration, Instant}};

const KEEP: Duration = Duration::from_secs(15 * 60);
const KEPT: usize = 8;
const TEXT_LIMIT: u64 = 512 * 1024;
const LINE_LIMIT: usize = 400;

#[derive(Serialize)]
pub(crate) struct FileActionPlugin { plugin: String, revision: String, id: String, label: String, extensions: Vec<String>, multi_select: bool }
#[derive(Serialize)]
pub(crate) struct ImporterPlugin { plugin: String, revision: String, label: String }

pub(crate) fn file_actions(app: &App) -> Result<Vec<FileActionPlugin>> {
    Ok(app.0.plugins.registry.sections(Point::FileAction, |m| m.file_action.as_ref())?.into_iter()
        .flat_map(|(plugin, revision, section)| section.actions.into_iter().map(move |a| FileActionPlugin {
            plugin: plugin.clone(), revision: revision.clone(), id: a.id, label: a.label.get().to_owned(), extensions: a.accepts_extensions, multi_select: a.multi_select,
        }))
        .collect())
}

pub(crate) fn importers(app: &App) -> Result<Vec<ImporterPlugin>> {
    Ok(app.0.plugins.registry.sections(Point::Importer, |m| m.importer.as_ref())?.into_iter()
        .map(|(plugin, revision, section)| ImporterPlugin { plugin, revision, label: section.label.get().to_owned() }).collect())
}

pub(crate) struct Pending { id: String, pub(crate) grant: Grant, pub(crate) staged: Staged, created: Instant }

#[derive(Default)]
pub(crate) struct Plans(Mutex<Vec<Pending>>);

impl Plans {
    fn keep(&self, grant: Grant, staged: Staged) -> String {
        let id = staged.stage.path().file_name().and_then(|n| n.to_str()).expect("stage name").to_owned();
        let mut plans = self.0.lock().expect("plans");
        plans.retain(|p| p.created.elapsed() < KEEP);
        if plans.len() >= KEPT { plans.remove(0); }
        plans.push(Pending { id: id.clone(), grant, staged, created: Instant::now() });
        id
    }
    pub(crate) fn take(&self, id: &str) -> Option<Pending> {
        let mut plans = self.0.lock().expect("plans");
        let at = plans.iter().position(|p| p.id == id)?;
        Some(plans.remove(at)).filter(|p| p.created.elapsed() < KEEP)
    }
    pub(crate) fn alive(&self, id: &str) -> bool {
        self.0.lock().expect("plans").iter().any(|p| p.id == id && p.created.elapsed() < KEEP)
    }
}

#[derive(Serialize)]
struct FileChange { path: String, op: TxKind, before: Option<u64>, after: Option<u64>, derived_from: Option<String>, diff: Option<String>, truncated: bool }
#[derive(Serialize)]
pub(crate) struct PlanView { plan_id: Option<String>, label: String, summary: String, skipped: usize, files: Vec<FileChange> }

fn text(path: &Path, size: u64) -> Option<String> {
    if size > TEXT_LIMIT { return None; }
    String::from_utf8(fs::read(path).ok()?).ok().filter(|s| !s.contains('\0'))
}

fn unified(old: &str, new: &str) -> (String, bool) {
    let patch = TextDiff::from_lines(old, new).unified_diff().context_radius(3).to_string();
    match patch.match_indices('\n').nth(LINE_LIMIT - 1) {
        Some((end, _)) if end + 1 < patch.len() => (patch[..=end].to_owned(), true),
        _ => (patch, false),
    }
}

fn view(root: &Path, staged: &Staged) -> PlanView {
    let files = staged.operations.iter().map(|op| {
        let current = root.join(&op.target_path);
        let next = op.staged_file.as_ref().map(|name| staged.stage.path().join(name));
        let before = (op.op != TxKind::Create).then(|| fs::metadata(&current).ok().map(|m| m.len())).flatten();
        let after = next.as_ref().and_then(|p| fs::metadata(p).ok()).map(|m| m.len());
        let (diff, truncated) = match (op.op, before, after, &next) {
            (TxKind::Replace, Some(b), Some(a), Some(next)) => match (text(&current, b), text(next, a)) {
                (Some(old), Some(new)) => { let (patch, cut) = unified(&old, &new); (Some(patch), cut) }
                _ => (None, false),
            },
            _ => (None, false),
        };
        FileChange { path: op.target_path.clone(), op: op.op, before, after, derived_from: op.derived_from.clone(), diff, truncated }
    }).collect();
    PlanView { plan_id: None, label: staged.label.clone(), summary: staged.summary.clone(), skipped: staged.skipped, files }
}

pub(crate) async fn retain(app: &App, grant: Grant, staged: Staged) -> Result<PlanView> {
    let root = app.0.plugins.root.clone();
    let (grant, staged, mut shown) = tokio::task::spawn_blocking(move || {
        let shown = view(&root, &staged);
        (grant, staged, shown)
    }).await?;
    if !staged.operations.is_empty() { shown.plan_id = Some(app.0.plans.keep(grant, staged)); }
    Ok(shown)
}

pub(crate) async fn keep(app: &App, grant: Grant, staged: Staged) -> Result<Response> {
    Ok(ok(&retain(app, grant, staged).await?))
}

#[cfg(test)]
mod tests {
    use super::{LINE_LIMIT, unified};

    #[test]
    fn unified_patch_keeps_line_numbers_and_stops_at_the_limit() {
        let (patch, truncated) = unified("import struct, json\n\nprint(1)\n", "import json\nimport struct\n\nprint(1)\n");
        assert!(!truncated);
        assert_eq!(patch.lines().collect::<Vec<_>>()[..3], ["@@ -1,3 +1,4 @@", "-import struct, json", "+import json"]);
        let long_old: String = (0..1000).map(|n| format!("a{n}\n")).collect();
        let long_new: String = (0..1000).map(|n| format!("b{n}\n")).collect();
        let (patch, truncated) = unified(&long_old, &long_new);
        assert!(truncated);
        assert_eq!(patch.lines().count(), LINE_LIMIT);
    }
}
