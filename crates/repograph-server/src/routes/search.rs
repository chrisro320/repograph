use super::{query::Params, run};
use crate::{error::{Fault, bad, classify, missing, ok}, plugins::Action, state::App};
use axum::{body::Bytes, extract::{Query, State}, http::StatusCode, response::{IntoResponse, Response}};
use repograph_core::search::{self, FileHit, SymbolHit, TextHit, terms::Kind};
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, time::{Duration, Instant}};

#[derive(Default, Serialize)]
struct Results<'a> {
    files: Vec<FileHit<'a>>,
    symbols: Vec<SymbolHit<'a>>,
    text: Vec<TextHit<'a>>,
    partial: bool,
    #[serde(rename = "match")]
    mode: &'static str,
}

pub(crate) async fn get(State(app): State<App>, Query(q): Query<Params>) -> Response {
    run(app, move |_, i| {
        let query = q.required("q")?.trim();
        if query.chars().count() > 128 { return Err(bad(repograph_core::tr!("server.message_057"))); }
        let limit = q.number("limit", 10)?.min(search::MAX_HITS);
        let noise = q.flag("include_noise", false)?;
        let kind = match q.get("kind") {
            None => Kind::All,
            Some("files") => Kind::Files,
            Some("symbols") => Kind::Symbols,
            Some("text") => Kind::Text,
            _ => return Err(bad(repograph_core::tr!("server.message_058"))),
        };
        let mode = match q.get("match") {
            None | Some("literal") => "literal",
            Some("terms") => "terms",
            _ => return Err(bad(repograph_core::tr!("server.message_059"))),
        };
        let deadline = || Instant::now() + Duration::from_millis(200);
        if mode == "terms" {
            let hits = search::terms::search(i, query, kind, noise, limit, deadline());
            return Ok(ok(&Results { files: hits.files, symbols: hits.symbols, text: hits.text, partial: hits.partial, mode }));
        }
        let mut result = Results { mode, ..Default::default() };
        if !query.is_empty() && limit > 0 {
            if matches!(kind, Kind::All | Kind::Files) { result.files = i.paths.search(&i.repo, query, limit); }
            if matches!(kind, Kind::All | Kind::Symbols) { result.symbols = i.symbols.search(query, limit); }
            if matches!(kind, Kind::All | Kind::Text) {
                (result.text, result.partial) = search::content(&i.repo, &i.contributions, query, noise, limit, deadline());
            }
        }
        Ok(ok(&result))
    }).await
}

pub(crate) async fn excerpt(State(app): State<App>, Query(q): Query<Params>) -> Response {
    run(app, move |_, i| {
        let path = q.path(&i.repo)?;
        let plugin = q.required("plugin")?;
        let text = i.contributions.get(plugin).and_then(|c| c.files.get(path.as_ref())).and_then(|item| item.text_excerpt.as_deref())
            .filter(|_| i.repo.file(&path).is_some_and(|f| !f.private_key && i.repo.unchanged(f)))
            .ok_or_else(|| missing(repograph_core::tr!("server.message_060")))?;
        Ok(ok(&serde_json::json!({"path":path, "content":text, "truncated":false, "language":"plaintext", "size":text.len()})))
    }).await
}

#[derive(Deserialize)]
struct RerankInput { q: String, candidates: Vec<Candidate> }

#[derive(Deserialize)]
struct Candidate { key: String, path: String, line: Option<usize> }

#[derive(Serialize)]
struct JudgeCandidate { key: String, path: String, text: String }

#[derive(Serialize)]
struct JudgeInput<'a> { question: &'a str, candidates: Vec<JudgeCandidate> }

#[derive(Deserialize, Serialize)]
struct RankedHit { key: String, reason: String }

#[derive(Deserialize, Serialize)]
struct Reranked { order: Vec<RankedHit>, model: String }

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Unavailable { NoModel, Budget, Provider }

#[derive(Deserialize)]
#[serde(tag = "decision", rename_all = "snake_case")]
enum JudgeFailure { Unavailable { code: Unavailable } }

#[derive(Deserialize)]
#[serde(untagged)]
enum JudgeReply { Ranked(Reranked), Failed(JudgeFailure) }

pub(crate) async fn rerank(State(app): State<App>, body: Bytes) -> Response {
    let result = async {
        let input: RerankInput = serde_json::from_slice(&body).map_err(|_| bad(repograph_core::tr!("server.message_061")))?;
        if input.q.trim().is_empty() || input.q.chars().count() > 128 {
            return Err(bad(repograph_core::tr!("server.message_062")));
        }
        if input.candidates.len() > 30 { return Err(bad(repograph_core::tr!("server.message_063"))); }
        let cancel = app.0.judge.begin_rerank();
        tokio::select! {
            biased;
            _ = cancel.cancelled() => Err(Fault(StatusCode::CONFLICT, "conflict", repograph_core::tr!("server.message_064").into()).into()),
            result = tokio::time::timeout(Action::RERANK_TIMEOUT, judge_rerank(app, input)) =>
                result.map_err(|_| Fault(StatusCode::GATEWAY_TIMEOUT, "internal", repograph_core::tr!("server.message_065").into()))?,
        }
    }.await;
    result.map_or_else(|e| classify(e).into_response(), |ranked| ok(&ranked))
}

async fn judge_rerank(app: App, input: RerankInput) -> anyhow::Result<Reranked> {
    let host = app.0.plugins.clone();
    let (judge, _) = tokio::task::spawn_blocking({
        let app = app.clone();
        let host = host.clone();
        move || app.0.judge.for_command(&host.registry, "rerank")
    }).await??.ok_or_else(|| Fault(StatusCode::NOT_IMPLEMENTED, "bad_request", repograph_core::tr!("server.message_066").into()))?;
    let lease = host.lease(judge).await?;
    if !lease.program.reads_items { return Err(bad(repograph_core::tr!("server.message_067"))); }
    app.index().await?;
    let (request, keys) = tokio::task::spawn_blocking(move || {
        let current = app.current_index();
        let _ = current.extracts.poll(&app, &current.repo);
        let index = app.current_index();
        let mut candidates: Vec<JudgeCandidate> = Vec::new();
        for hit in input.candidates {
            if candidates.iter().any(|c| c.key == hit.key) { continue; }
            if let Some(text) = search::rerank_text(&index, &hit.path, hit.line) {
                candidates.push(JudgeCandidate { key: hit.key, path: hit.path, text });
            }
        }
        let input = JudgeInput { question: input.q.trim(), candidates };
        let request = serde_json::to_vec(&input)?;
        Ok::<_, serde_json::Error>((request, input.candidates.into_iter().map(|hit| hit.key).collect::<HashSet<_>>()))
    }).await??;
    let reply = lease.call::<JudgeReply>(Action::Rerank, &request, |_| true).await?;
    match reply {
        JudgeReply::Ranked(mut ranked) => {
            let mut keys = keys;
            ranked.order.retain(|hit| keys.remove(&hit.key));
            Ok(ranked)
        }
        JudgeReply::Failed(JudgeFailure::Unavailable { code }) => Err(match code {
            Unavailable::NoModel => Fault(StatusCode::SERVICE_UNAVAILABLE, "unavailable", repograph_core::tr!("server.message_068").into()),
            Unavailable::Budget | Unavailable::Provider => Fault(StatusCode::BAD_GATEWAY, "internal", repograph_core::tr!("server.message_069").into()),
        }.into()),
    }
}
