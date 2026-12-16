use super::catalog::body;
use crate::{changes, error::{Fault, bad, classify, ok}, plugins::runtime::{Link, Outcome, Session, TurnEvent, TurnImage}, state::{App, Generation}, topics::{IMAGE_BYTES, Topics, image_kind}};
use anyhow::Result;
use axum::{body::{Body, Bytes}, extract::{Path, Query, State}, http::{StatusCode, header}, response::{IntoResponse, Response}};
use base64::Engine;
use repograph_core::{api::FileKind, context::focus::{Focus, MAX_FOCUS, resolve}};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{sync::Arc, time::Duration};
use tokio::{io::{AsyncWriteExt, DuplexStream}, sync::mpsc};
use tokio_util::io::ReaderStream;

const TEXT: usize = 20_000;
const IMAGES: usize = 4;
const PREVIEWS: usize = 8;
const PREVIEW_WIDTH: usize = 1024;

fn reply(result: Result<Response>) -> Response {
    result.unwrap_or_else(|e| classify(e).into_response())
}

fn gone() -> anyhow::Error { Fault(StatusCode::GONE, "closed", repograph_core::tr!("server.message_076").into()).into() }

async fn store<T: Send + 'static>(app: &App, work: impl FnOnce(&Topics) -> Result<T> + Send + 'static) -> Result<T> {
    let app = app.clone();
    tokio::task::spawn_blocking(move || work(&app.0.topics)).await?
}

fn now() -> i64 { chrono::Utc::now().timestamp() }

pub(crate) async fn topics(State(app): State<App>) -> Response {
    reply(async { Ok(ok(&store(&app, Topics::list).await?)) }.await)
}

pub(crate) async fn create_topic(State(app): State<App>, b: Bytes) -> Response {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Input { plugin: String }
    reply(async {
        let input: Input = body(&b)?;
        let plugins = app.0.plugins.clone();
        let known = tokio::task::spawn_blocking(move || plugins.registry.assistants()).await??.into_iter().any(|a| a.plugin == input.plugin);
        if !known { return Err(Fault(StatusCode::UNPROCESSABLE_ENTITY, "invalid", repograph_core::tr!("server.message_077").into()).into()); }
        Ok(ok(&store(&app, move |topics| topics.create(&input.plugin)).await?))
    }.await)
}

pub(crate) async fn rename_topic(State(app): State<App>, Path(id): Path<String>, b: Bytes) -> Response {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Input { title: String }
    reply(async {
        let input: Input = body(&b)?;
        Ok(ok(&store(&app, move |topics| topics.rename(&id, &input.title)).await?))
    }.await)
}

#[derive(Deserialize)]
pub(crate) struct TopicOperation { operation: Option<String> }

pub(crate) async fn delete_topic(State(app): State<App>, Path(id): Path<String>, Query(query): Query<TopicOperation>) -> Response {
    reply(async {
        let deletable = {
            let id = id.clone();
            let operation = query.operation.clone();
            store(&app, move |topics| topics.deletable(&id, operation.as_deref())).await?
        };
        if !deletable { return Ok(ok(&json!({"id": id, "deleted": false}))); }
        app.0.sessions.close_topic(&id).await;
        let deleted = {
            let id = id.clone();
            store(&app, move |topics| topics.delete(&id, query.operation.as_deref())).await?
        };
        Ok(ok(&json!({"id": id, "deleted": deleted})))
    }.await)
}

pub(crate) async fn restore_topic(State(app): State<App>, Path(id): Path<String>, Query(query): Query<TopicOperation>) -> Response {
    reply(async {
        let target = id.clone();
        store(&app, move |topics| topics.restore(&target, query.operation.as_deref())).await?;
        Ok(ok(&json!({"id": id, "restored": true})))
    }.await)
}

pub(crate) async fn topic_messages(State(app): State<App>, Path(id): Path<String>) -> Response {
    reply(async {
        let mut records = store(&app, move |topics| topics.transcript(&id)).await?;
        for proposal in records.iter_mut().filter_map(|r| r.get_mut("proposals")).filter_map(Value::as_array_mut).flatten() {
            let stale = proposal.get("plan_id").and_then(Value::as_str).is_some_and(|plan| !app.0.plans.alive(plan));
            if stale { proposal["plan_id"] = Value::Null; }
        }
        Ok(ok(&records))
    }.await)
}

pub(crate) async fn upload_image(State(app): State<App>, Path(id): Path<String>, b: Bytes) -> Response {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Input { data: String }
    reply(async {
        let input: Input = body(&b)?;
        if input.data.len() > IMAGE_BYTES.div_ceil(3) * 4 { return Err(Fault(StatusCode::PAYLOAD_TOO_LARGE, "quota_exceeded", repograph_core::tr!("server.message_030").into()).into()); }
        let bytes = base64::engine::general_purpose::STANDARD.decode(input.data.as_bytes()).map_err(|_| bad(repograph_core::tr!("server.message_078")))?;
        let name = store(&app, move |topics| topics.save_image(&id, &bytes)).await?;
        Ok(ok(&json!({"name": name})))
    }.await)
}

pub(crate) async fn topic_image(State(app): State<App>, Path((id, name)): Path<(String, String)>) -> Response {
    reply(async {
        let (path, mime) = store(&app, move |topics| topics.image(&id, &name)).await?;
        let bytes = tokio::fs::read(path).await?;
        Ok(([(header::CONTENT_TYPE, mime), (header::CACHE_CONTROL, "private, max-age=31536000, immutable")], bytes).into_response())
    }.await)
}

pub(crate) async fn open(State(app): State<App>, Path(plugin): Path<String>, b: Bytes) -> Response {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Input { revision: String, topic: String }
    reply(async {
        let input: Input = body(&b)?;
        let id = input.topic.clone();
        let (topic, work) = store(&app, move |topics| Ok((topics.get(&id)?, topics.work(&id)?))).await?;
        if topic.plugin != plugin { return Err(Fault(StatusCode::CONFLICT, "conflict", repograph_core::tr!("server.message_079").into()).into()); }
        let session = app.0.sessions.open(&plugin, &input.revision, app.0.read_only, &topic.id, work).await?;
        Ok(ok(&json!({"session_id": session.id, "label": session.label})))
    }.await)
}

pub(crate) async fn cancel(State(app): State<App>, Path(id): Path<String>) -> Response {
    reply(async {
        app.0.sessions.get(&id).ok_or_else(gone)?.cancel();
        Ok(ok(&json!({"session_id": id})))
    }.await)
}

pub(crate) async fn close(State(app): State<App>, Path(id): Path<String>) -> Response {
    let closed = app.0.sessions.close(&id).await;
    ok(&json!({"session_id": id, "closed": closed}))
}

struct Turn { text: String, context: Value, images: Vec<TurnImage>, previews: Vec<String> }

pub(crate) async fn turn(State(app): State<App>, Path(id): Path<String>, b: Bytes) -> Response {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Input { text: String, #[serde(default)] paths: Vec<String>, #[serde(default)] images: Vec<String>, #[serde(default)] focus: Vec<Focus> }
    let ready = async {
        let input: Input = body(&b)?;
        if input.text.trim().is_empty() || input.text.chars().count() > TEXT { return Err(bad(repograph_core::tr!("server.message_080", TEXT = TEXT))); }
        if input.images.len() > IMAGES { return Err(bad(repograph_core::tr!("server.message_081", IMAGES = IMAGES))); }
        if input.focus.len() > MAX_FOCUS { return Err(bad(repograph_core::tr!("server.message_082", MAX_FOCUS = MAX_FOCUS))); }
        let session = app.0.sessions.get(&id).ok_or_else(gone)?;
        if session.busy() { return Err(Fault(StatusCode::CONFLICT, "conflict", repograph_core::tr!("server.message_083").into()).into()); }
        let (topic, names) = (session.topic.clone(), input.images.clone());
        let images = store(&app, move |topics| {
            names.iter().enumerate().map(|(n, name)| {
                let (path, _) = topics.image(&topic, name)?;
                let bytes = std::fs::read(path)?;
                let (ext, mime) = image_kind(&bytes).ok_or_else(|| bad(repograph_core::tr!("server.message_078")))?;
                Ok(TurnImage { bytes, ext, mime, label: repograph_core::tr!("server.message_084", arg0 = n + 1) })
            }).collect::<Result<Vec<_>>>()
        }).await?;
        let generation = app.index().await?;
        let previews = input.paths.iter().filter(|p| generation.repo.file(p).is_some_and(|f| !f.is_linked() && matches!(f.kind, FileKind::Image | FileKind::Video))).take(PREVIEWS).cloned().collect();
        let (packed, paths, focus, drift) = (generation.clone(), input.paths.clone(), input.focus, app.0.drift.latest());
        let context = tokio::task::spawn_blocking(move || -> Result<Value> {
            let mut packet = repograph_core::context::packet(&packed.repo, &packed.refs, &paths)?;
            packet.focus = resolve(&packed.partition, Some(&drift), &focus);
            Ok(serde_json::to_value(packet)?)
        }).await??;
        let record = json!({"role": "user", "text": input.text, "paths": input.paths, "images": input.images, "at": now()});
        let (topic, title) = (session.topic.clone(), input.text.clone());
        store(&app, move |topics| topics.append(&topic, &record, Some(&title))).await?;
        Ok((session, generation, Turn { text: input.text, context, images, previews }))
    }.await;
    let (session, generation, turn) = match ready { Ok(ready) => ready, Err(e) => return classify(e).into_response() };
    let (reader, writer) = tokio::io::duplex(64 * 1024);
    tokio::spawn(stream(app, session, generation, turn, writer));
    Response::builder()
        .header(header::CONTENT_TYPE, "text/event-stream; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-cache")
        .body(Body::from_stream(ReaderStream::new(reader)))
        .expect("event stream response")
}

#[derive(Default)]
pub(super) struct Reply { pub(super) text: String, links: Vec<Link>, proposals: Vec<Value>, error: Option<String>, cancelled: bool, incomplete: bool }

impl Reply {
    fn rewind(&mut self, length: u64) {
        let mut units = 0u64;
        for (at, c) in self.text.char_indices() {
            units += c.len_utf16() as u64;
            if units > length { self.text.truncate(at); return; }
        }
    }
    fn record(&self) -> Value {
        json!({"role": "assistant", "text": self.text, "links": self.links, "proposals": self.proposals,
            "error": self.error, "cancelled": self.cancelled, "incomplete": self.incomplete, "at": now()})
    }
}

pub(super) async fn emit(out: &mut DuplexStream, name: &str, data: &impl Serialize) -> std::io::Result<()> {
    let line = format!("event: {name}\ndata: {}\n\n", serde_json::to_string(data).expect("event payload"));
    out.write_all(line.as_bytes()).await
}

fn known(generation: &Generation, links: Vec<Link>) -> Vec<Link> {
    links.into_iter().filter_map(|mut link| {
        let path = repograph_core::paths::normalize(&link.path).ok()?.into_owned();
        (!path.is_empty() && (generation.repo.file(&path).is_some() || generation.repo.dirs.contains_key(path.as_str()))).then(|| { link.path = path; link })
    }).collect()
}

async fn forward(out: &mut DuplexStream, generation: &Generation, reply: &mut Reply, event: TurnEvent) -> std::io::Result<()> {
    match event {
        TurnEvent::Delta(text) => {
            reply.text.push_str(&text);
            emit(out, "text_delta", &json!({"text": text})).await
        }
        TurnEvent::Rewind(length) => {
            reply.rewind(length);
            emit(out, "text_rewind", &json!({"length": length})).await
        }
        TurnEvent::Status(text) => emit(out, "status", &json!({"text": text})).await,
        TurnEvent::Evidence(links) => {
            let links = known(generation, links);
            for link in &links {
                if !reply.links.iter().any(|seen| seen.path == link.path && seen.line == link.line) { reply.links.push(link.clone()); }
            }
            if links.is_empty() { Ok(()) } else { emit(out, "evidence_links", &json!({"links": links})).await }
        }
    }
}

fn previews(app: &App, generation: &Generation, paths: &[String]) -> Vec<TurnImage> {
    paths.iter().filter_map(|path| {
        let repograph_core::thumbs::Thumbnail::Cached(file) = app.0.thumbs.get(&generation.repo, &app.0.cache_dir, path, PREVIEW_WIDTH).ok()? else { return None };
        let bytes = std::fs::read(file).ok()?;
        let (ext, mime) = image_kind(&bytes)?;
        Some(TurnImage { bytes, ext, mime, label: repograph_core::tr!("server.message_085", path = path) })
    }).collect()
}

async fn stream(app: App, session: Arc<Session>, generation: Arc<Generation>, turn: Turn, mut out: DuplexStream) {
    let mut reply = Reply::default();
    let Turn { text, context, mut images, previews: paths } = turn;
    if !paths.is_empty() {
        let _ = emit(&mut out, "status", &json!({"text": repograph_core::tr!("server.message_086")})).await;
        let (shown, generation) = (app.clone(), generation.clone());
        images.extend(tokio::task::spawn_blocking(move || previews(&shown, &generation, &paths)).await.unwrap_or_default());
    }
    let outcome = relay(&mut out, &session, &generation, &mut reply, &text, context, images).await;
    let end = match outcome {
        Ok(Outcome::Done { proposal, incomplete }) => {
            if let Some(proposal) = proposal {
                let (label, state, repo) = (repograph_core::tr!("server.message_087", arg0 = session.label), session.state().to_owned(), generation.repo.clone());
                let owner = session.clone();
                let adopted = tokio::task::spawn_blocking(move || -> Result<_> {
                    let grant = owner.grant()?;
                    let staged = grant.adopt(&repo, label, proposal, &state)?;
                    Ok((grant, staged))
                }).await.map_err(anyhow::Error::from).and_then(|r| r);
                let shown = match adopted { Ok((grant, staged)) => changes::retain(&app, grant, staged).await, Err(e) => Err(e) };
                let _ = match shown {
                    Ok(view) => {
                        reply.proposals.push(serde_json::to_value(&view).unwrap_or(Value::Null));
                        emit(&mut out, "proposal", &view).await
                    }
                    Err(e) => {
                        let f = classify(e);
                        reply.error = Some(f.2.clone());
                        emit(&mut out, "error", &json!({"code": f.1, "message": f.2, "session_closed": false})).await
                    }
                };
            }
            reply.incomplete = incomplete;
            Some(json!({"cancelled": false, "incomplete": incomplete}))
        }
        Ok(Outcome::Cancelled) => {
            reply.cancelled = true;
            Some(json!({"cancelled": true, "incomplete": false}))
        }
        Err(e) => {
            let f = classify(e);
            reply.error = Some(f.2.clone());
            let _ = emit(&mut out, "error", &json!({"code": f.1, "message": f.2, "session_closed": !session.alive()})).await;
            None
        }
    };
    if let Some(end) = end { let _ = emit(&mut out, "turn_done", &end).await; }
    let (topic, record) = (session.topic.clone(), reply.record());
    if let Err(e) = store(&app, move |topics| topics.append(&topic, &record, None)).await {
        eprintln!("repograph: assistant transcript not saved: {e:#}");
    }
}

pub(super) async fn relay(out: &mut DuplexStream, session: &Session, generation: &Generation, reply: &mut Reply, text: &str, context: Value, images: Vec<TurnImage>) -> Result<Outcome> {
    let (tx, mut rx) = mpsc::channel(64);
    let send = session.send(text, context, images, tx);
    tokio::pin!(send);
    let mut heartbeat = tokio::time::interval(Duration::from_secs(10));
    heartbeat.tick().await;
    let outcome = loop {
        tokio::select! {
            outcome = &mut send => break outcome,
            Some(event) = rx.recv() => if forward(out, generation, reply, event).await.is_err() { session.cancel(); },
            _ = heartbeat.tick() => if out.write_all(b": keep-alive\n\n").await.is_err() { session.cancel(); },
        }
    };
    while let Ok(event) = rx.try_recv() { let _ = forward(out, generation, reply, event).await; }
    outcome
}
