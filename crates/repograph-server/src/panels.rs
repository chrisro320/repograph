use crate::{error::{classify, missing}, plugins::runtime::{self, CancellationToken, Prepared, valid_path}, state::App};
use anyhow::Result;
use repograph_core::{kinds::extension, plugins::{MountPoint, Point}};
use serde::Serialize;
use serde_json::{Map, Value, json};
use std::{fs, path::PathBuf};

#[derive(Serialize)]
pub(crate) struct PanelPlugin { id: String, revision: String, title: String, icon: String, mounts: Vec<MountPoint>, extensions: Vec<String> }

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
enum State { Ready, Error }

#[derive(Serialize)]
pub(crate) struct PanelCard { id: String, title: String, icon: String, state: State, blocks: Vec<Value>, error: Option<String> }

pub(crate) fn available(app: &App) -> Result<Vec<PanelPlugin>> {
    Ok(app.0.plugins.registry.sections(Point::Panel, |m| m.panel.as_ref())?.into_iter().map(|(id, revision, s)| PanelPlugin {
        id, revision, title: s.title.get().to_owned(), icon: s.icon, mounts: s.mount_points, extensions: s.match_extensions,
    }).collect())
}

pub(crate) fn scalar(v: &Value) -> bool { !v.is_array() && !v.is_object() }
pub(crate) fn label(v: &Value) -> bool { v.as_str().is_some_and(|s| !s.trim().is_empty()) }
fn list(block: &Map<String, Value>, key: &str, each: impl Fn(&Value) -> bool) -> bool {
    block.get(key).and_then(Value::as_array).is_some_and(|items| items.iter().all(each))
}

fn valid_block(value: &Value) -> bool {
    let Some(block) = value.as_object() else { return false };
    if !block.keys().all(|k| matches!(k.as_str(), "kind" | "label" | "entries" | "columns" | "rows")) || !block.get("label").is_none_or(Value::is_string) {
        return false;
    }
    match block.get("kind").and_then(Value::as_str) {
        Some("kv") => list(block, "entries", |e| e.as_array().is_some_and(|pair| pair.len() == 2 && label(&pair[0]) && scalar(&pair[1]))),
        Some("badge_list" | "tree") => list(block, "entries", label),
        Some("file_links") => list(block, "entries", |e| e.as_str().is_some_and(valid_path)),
        Some("metric_bar") => list(block, "entries", |e| e.as_array().is_some_and(|m| m.len() == 3 && label(&m[0])
            && matches!((m[1].as_f64(), m[2].as_f64()), (Some(value), Some(max)) if max > 0.0 && (0.0..=max).contains(&value)))),
        Some("table") => {
            let width = block.get("columns").and_then(Value::as_array).filter(|c| !c.is_empty() && c.iter().all(label)).map(Vec::len);
            width.is_some_and(|width| list(block, "rows", |row| row.as_array().is_some_and(|cells| cells.len() == width && cells.iter().all(scalar))))
        }
        _ => false,
    }
}

type Reply = (String, Vec<Value>);
type Found = (PanelPlugin, Option<PathBuf>, Option<Reply>);

fn reply(value: Value) -> Result<Reply> {
    let Value::Object(mut result) = value else { return Err(runtime::invalid_reply()) };
    let (Some(Value::String(title)), Some(Value::Array(blocks))) = (result.remove("title"), result.remove("blocks")) else { return Err(runtime::invalid_reply()) };
    if !result.is_empty() || title.trim().is_empty() || blocks.is_empty() || !blocks.iter().all(valid_block) { return Err(runtime::invalid_reply()); }
    Ok((title, blocks))
}

enum Slot { Ready(PanelCard), Running(tokio::task::JoinHandle<PanelCard>) }

pub(crate) async fn inspect(app: App, path: String, mount: MountPoint) -> Result<Vec<PanelCard>> {
    let locale = repograph_core::i18n::current();
    let generation = app.index().await?;
    let mount_name = serde_json::to_value(mount)?.as_str().unwrap_or_default().to_owned();
    let found = {
        let (app, path, mount_name) = (app.clone(), path.clone(), mount_name.clone());
        tokio::task::spawn_blocking(move || -> Result<Vec<Found>> {
            let file = generation.repo.file(&path).ok_or_else(|| missing(repograph_core::tr!("server.message_000")))?;
            if file.is_linked() { return Ok(Vec::new()); }
            let ext = extension(&path);
            let sha = generation.repo.hash(file).map(|hash| hash.to_string());
            Ok(available(&app)?.into_iter()
                .filter(|p| p.mounts.contains(&mount) && (p.extensions.is_empty() || p.extensions.iter().any(|e| e.eq_ignore_ascii_case(ext))))
                .map(|p| {
                    let cache = sha.as_ref().map(|sha| app.0.cache_dir.join("derived").join(&p.id).join(&p.revision).join(format!("panel-{}-{mount_name}-{sha}.json", locale.tag())));
                    let cached = cache.as_ref().and_then(|f| fs::read(f).ok()).and_then(|bytes| serde_json::from_slice(&bytes).ok()).and_then(|v| reply(v).ok());
                    (p, cache, cached)
                }).collect())
        }).await??
    };
    let cancel = CancellationToken::new();
    let _guard = cancel.clone().drop_guard();
    let slots: Vec<Slot> = found.into_iter().map(|(plugin, cache, cached)| match cached {
        Some((title, blocks)) => Slot::Ready(PanelCard { id: plugin.id, title, icon: plugin.icon, state: State::Ready, blocks, error: None }),
        None => {
            let (root, path, cancel) = (app.0.plugins.root.clone(), path.clone(), cancel.child_token());
            Slot::Running(tokio::spawn(async move {
                let result = async {
                    let prepared = tokio::task::spawn_blocking({
                        let id = plugin.id.clone();
                        move || -> Result<Prepared> {
                            let prepared = Prepared::resolve(&root, &id, Point::Panel, &runtime::capabilities())?.with_locale(locale);
                            prepared.require_project_read()?;
                            Ok(prepared)
                        }
                    }).await??;
                    let mut output = prepared.run("inspect_target", vec![json!({"path": path, "mount": mount})], cancel, |v, _| reply(v)).await?;
                    Ok::<_, anyhow::Error>(output.results.pop().expect("one shot"))
                }.await;
                match result {
                    Ok((title, blocks)) => {
                        if let Some(cache) = cache {
                            let body = json!({"title": title, "blocks": blocks});
                            let _ = tokio::task::spawn_blocking(move || -> Result<()> {
                                let dir = cache.parent().expect("cache dir");
                                fs::create_dir_all(dir)?;
                                let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
                                serde_json::to_writer(&mut tmp, &body)?;
                                tmp.persist(&cache)?;
                                Ok(())
                            }).await;
                        }
                        PanelCard { id: plugin.id, title, icon: plugin.icon, state: State::Ready, blocks, error: None }
                    }
                    Err(e) => PanelCard { id: plugin.id, title: plugin.title, icon: plugin.icon, state: State::Error, blocks: Vec::new(), error: Some(classify(e).2) },
                }
            }))
        }
    }).collect();
    let mut cards = Vec::with_capacity(slots.len());
    for slot in slots {
        cards.push(match slot { Slot::Ready(card) => card, Slot::Running(task) => task.await? });
    }
    Ok(cards)
}

#[cfg(test)]
mod tests {
    use super::reply;
    use serde_json::json;

    #[test]
    fn panel_replies_must_match_host_render_shapes() {
        let good = json!([
            {"kind":"kv","label":"基本","entries":[["頁數","33"],["文字層",true],["作者",null]]},
            {"kind":"table","columns":["名稱","列數"],"rows":[["摘要",2]]},
            {"kind":"metric_bar","entries":[["用量",3,4]]},
            {"kind":"file_links","entries":["docs/a.md"]},
            {"kind":"tree","entries":["Motivation"]},
        ]);
        assert_eq!(reply(json!({"title":"摘要","blocks":good})).unwrap().1.len(), 5);
        for blocks in [
            json!([]),
            json!([{"kind":"kv","entries":[["頁數"]]}]),
            json!([{"kind":"kv","entries":[["頁數",["33"]]]}]),
            json!([{"kind":"table","columns":["名稱","列數"],"rows":[["摘要"]]}]),
            json!([{"kind":"file_links","entries":["../secret"]}]),
            json!([{"kind":"metric_bar","entries":[["用量",5,4]]}]),
            json!([{"kind":"html","entries":["<b>x</b>"]}]),
            json!([{"kind":"tree","entries":["x"],"script":"alert(1)"}]),
        ] {
            assert!(reply(json!({"title":"摘要","blocks":blocks})).is_err(), "{blocks}");
        }
        assert!(reply(json!({"title":"摘要","blocks":[{"kind":"tree","entries":["x"]}],"plugin_id":"docs"})).is_err());
        assert!(reply(json!({"title":" ","blocks":[{"kind":"tree","entries":["x"]}]})).is_err());
    }
}
