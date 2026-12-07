use super::catalog::body;
use crate::{changes, error::{Fault, bad, classify, ok}, plugins::runtime::{Link, Outcome, Session, TurnEvent}, state::{App, Generation}};
use anyhow::Result;
use axum::{body::{Body, Bytes}, extract::{Path, State}, http::{StatusCode, header}, response::{IntoResponse, Response}};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{sync::Arc, time::Duration};
use tokio::{io::{AsyncWriteExt, DuplexStream}, sync::mpsc};
use tokio_util::io::ReaderStream;

const TEXT: usize = 20_000;

fn reply(result: Result<Response>) -> Response {
    result.unwrap_or_else(|e| classify(e).into_response())
}

fn gone() -> anyhow::Error { Fault(StatusCode::GONE, "closed", "這段對話已結束，請重新開始。".into()).into() }

pub(crate) async fn open(State(app): State<App>, Path(plugin): Path<String>, b: Bytes) -> Response {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Input { revision: String }
    reply(async {
        let input: Input = body(&b)?;
        let session = app.0.sessions.open(&plugin, &input.revision, app.0.read_only).await?;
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

pub(crate) async fn turn(State(app): State<App>, Path(id): Path<String>, b: Bytes) -> Response {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Input { text: String, #[serde(default)] paths: Vec<String> }
    let ready = async {
        let input: Input = body(&b)?;
        if input.text.trim().is_empty() || input.text.chars().count() > TEXT { return Err(bad(format!("請輸入要問助理的內容，最多 {TEXT} 字。"))); }
        let session = app.0.sessions.get(&id).ok_or_else(gone)?;
        if session.busy() { return Err(Fault(StatusCode::CONFLICT, "conflict", "上一個問題還在回答，請等它結束或先按停止。".into()).into()); }
        let generation = app.index().await?;
        let (packed, paths) = (generation.clone(), input.paths);
        let context = tokio::task::spawn_blocking(move || -> Result<Value> {
            Ok(serde_json::to_value(repograph_core::context::packet(&packed.repo, &packed.refs, &paths)?)?)
        }).await??;
        Ok((input.text, session, generation, context))
    }.await;
    let (text, session, generation, context) = match ready { Ok(ready) => ready, Err(e) => return classify(e).into_response() };
    let (reader, writer) = tokio::io::duplex(64 * 1024);
    tokio::spawn(stream(app, session, generation, text, context, writer));
    Response::builder()
        .header(header::CONTENT_TYPE, "text/event-stream; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-cache")
        .body(Body::from_stream(ReaderStream::new(reader)))
        .expect("event stream response")
}

async fn emit(out: &mut DuplexStream, name: &str, data: &impl Serialize) -> std::io::Result<()> {
    let line = format!("event: {name}\ndata: {}\n\n", serde_json::to_string(data).expect("event payload"));
    out.write_all(line.as_bytes()).await
}

fn known(generation: &Generation, links: Vec<Link>) -> Vec<Link> {
    links.into_iter().filter_map(|mut link| {
        let path = repograph_core::paths::normalize(&link.path).ok()?.into_owned();
        (!path.is_empty() && (generation.repo.file(&path).is_some() || generation.repo.dirs.contains_key(path.as_str()))).then(|| { link.path = path; link })
    }).collect()
}

async fn forward(out: &mut DuplexStream, generation: &Generation, event: TurnEvent) -> std::io::Result<()> {
    match event {
        TurnEvent::Delta(text) => emit(out, "text_delta", &json!({"text": text})).await,
        TurnEvent::Status(text) => emit(out, "status", &json!({"text": text})).await,
        TurnEvent::Evidence(links) => {
            let links = known(generation, links);
            if links.is_empty() { Ok(()) } else { emit(out, "evidence_links", &json!({"links": links})).await }
        }
    }
}

async fn stream(app: App, session: Arc<Session>, generation: Arc<Generation>, text: String, context: Value, mut out: DuplexStream) {
    let (tx, mut rx) = mpsc::channel(64);
    let send = session.send(&text, context, tx);
    tokio::pin!(send);
    let mut heartbeat = tokio::time::interval(Duration::from_secs(10));
    heartbeat.tick().await;
    let outcome = loop {
        tokio::select! {
            outcome = &mut send => break outcome,
            Some(event) = rx.recv() => if forward(&mut out, &generation, event).await.is_err() { session.cancel(); },
            _ = heartbeat.tick() => if out.write_all(b": keep-alive\n\n").await.is_err() { session.cancel(); },
        }
    };
    while let Ok(event) = rx.try_recv() { let _ = forward(&mut out, &generation, event).await; }
    let end = match outcome {
        Ok(Outcome::Done(proposal)) => {
            if let Some(proposal) = proposal {
                let (label, state, repo) = (format!("{}的修改", session.label), session.state().to_owned(), generation.repo.clone());
                let owner = session.clone();
                let adopted = tokio::task::spawn_blocking(move || -> Result<_> {
                    let grant = owner.grant()?;
                    let staged = grant.adopt(&repo, label, proposal, &state)?;
                    Ok((grant, staged))
                }).await.map_err(anyhow::Error::from).and_then(|r| r);
                let shown = match adopted { Ok((grant, staged)) => changes::retain(&app, grant, staged).await, Err(e) => Err(e) };
                let _ = match shown {
                    Ok(view) => emit(&mut out, "proposal", &view).await,
                    Err(e) => { let f = classify(e); emit(&mut out, "error", &json!({"code": f.1, "message": f.2, "session_closed": false})).await }
                };
            }
            json!({"cancelled": false})
        }
        Ok(Outcome::Cancelled) => json!({"cancelled": true}),
        Err(e) => {
            let f = classify(e);
            let _ = emit(&mut out, "error", &json!({"code": f.1, "message": f.2, "session_closed": !session.alive()})).await;
            return;
        }
    };
    let _ = emit(&mut out, "turn_done", &end).await;
}
