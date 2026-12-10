use super::{assistant::{Reply, emit, relay}, catalog::body, query::Params, run};
use crate::{error::{classify, ok}, plugins::runtime::{Outcome, Session}, state::{App, Generation}, topics::{private_dir, private_file, project_dir}};
use anyhow::Result;
use axum::{body::{Body, Bytes}, extract::{Query, State}, http::header, response::{IntoResponse, Response}};
use repograph_core::git;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{path::{Path, PathBuf}, sync::Arc};
use tempfile::TempDir;
use tokio::io::DuplexStream;
use tokio_util::io::ReaderStream;

const FILES: usize = 300;
const PER_FILE: usize = 6_000;
const TOTAL: usize = 60_000;
const REQUEST: &str = "Write the missing description for this commit. context.commit holds its metadata, changed files and patch. \
Reply in Traditional Chinese (Taiwan) with 2 to 6 lines, each starting with \"- \": what changed and why it matters to people using the project, most important first. \
Output only those lines, with no heading, preamble, closing remark, code block, file citation or proposal. Read project files only when the patch alone is unclear.";

#[derive(Serialize, Deserialize)]
struct Note { sha: String, text: String, assistant: String, at: i64 }

struct Pending { sha: String, context: Value, dir: PathBuf, work: TempDir }

fn notes(root: &Path) -> Result<PathBuf> { project_dir(root, "commit-notes") }

pub(crate) async fn note(State(app): State<App>, Query(q): Query<Params>) -> Response {
    run(app, move |_, i| {
        let sha = git::commit_id(&i.repo.root, q.required("sha")?)?;
        let note = match std::fs::read(notes(&i.repo.root)?.join(format!("{sha}.json"))) {
            Ok(bytes) => serde_json::from_slice::<Note>(&bytes).ok(),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(e.into()),
        };
        Ok(ok(&note))
    })
    .await
}

fn prepare(generation: &Generation, rev: &str) -> Result<(String, Value)> {
    let repo = &generation.repo;
    let detail = git::commit(&repo.root, &repo.settings.config.scan, rev)?;
    let shown = || detail.files.iter().filter(|f| !repo.file(&f.path).is_some_and(|f| f.private_key)).take(FILES);
    let paths: Vec<String> = shown().flat_map(|f| std::iter::once(f.path.clone()).chain(f.old_path.clone())).collect();
    let brief = &detail.entry.brief;
    let patch = git::patch(&repo.root, &brief.sha, &paths, PER_FILE, TOTAL)?;
    let mut context = serde_json::to_value(repograph_core::context::packet(repo, &generation.refs, &[])?)?;
    context["commit"] = json!({
        "sha": brief.sha, "subject": brief.subject, "author": brief.author, "date": brief.date, "parents": detail.parents,
        "files_changed": detail.entry.files_changed, "insertions": detail.entry.insertions, "deletions": detail.entry.deletions,
        "files": shown().map(|f| json!({"path": f.path, "old_path": f.old_path, "status": f.status, "additions": f.additions, "deletions": f.deletions})).collect::<Vec<_>>(),
        "patch": patch.text, "patch_truncated": patch.truncated,
    });
    Ok((brief.sha.clone(), context))
}

pub(crate) async fn explain(State(app): State<App>, Query(q): Query<Params>, b: Bytes) -> Response {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Input { plugin: String, revision: String }
    let ready = async {
        let input: Input = body(&b)?;
        let rev = q.required("sha")?.to_owned();
        let generation = app.index().await?;
        let packed = generation.clone();
        let (sha, context, dir, work) = tokio::task::spawn_blocking(move || -> Result<_> {
            let (sha, context) = prepare(&packed, &rev)?;
            let dir = notes(&packed.repo.root)?;
            private_dir(&dir)?;
            let work = tempfile::Builder::new().prefix("work-").tempdir_in(&dir)?;
            private_dir(&work.path().join("tmp"))?;
            Ok((sha, context, dir, work))
        }).await??;
        let session = app.0.sessions.open(&input.plugin, &input.revision, app.0.read_only, &format!("commit-{sha}"), work.path().to_owned()).await?;
        Ok((session, generation, Pending { sha, context, dir, work }))
    }.await;
    let (session, generation, pending) = match ready { Ok(ready) => ready, Err(e) => return classify(e).into_response() };
    let (reader, writer) = tokio::io::duplex(64 * 1024);
    tokio::spawn(stream(app, session, generation, pending, writer));
    Response::builder()
        .header(header::CONTENT_TYPE, "text/event-stream; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-cache")
        .body(Body::from_stream(ReaderStream::new(reader)))
        .expect("event stream response")
}

async fn stream(app: App, session: Arc<Session>, generation: Arc<Generation>, pending: Pending, mut out: DuplexStream) {
    let Pending { sha, context, dir, work } = pending;
    let mut reply = Reply::default();
    let outcome = relay(&mut out, &session, &generation, &mut reply, REQUEST, context, Vec::new()).await;
    let cancelled = matches!(outcome, Ok(Outcome::Cancelled));
    let failure = match outcome {
        Ok(Outcome::Done { incomplete, .. }) if incomplete || reply.text.trim().is_empty() => Some("這次摘要沒有寫完，可以再試一次。".to_owned()),
        Ok(Outcome::Done { .. }) => {
            let note = Note { sha: sha.clone(), text: reply.text.trim().to_owned(), assistant: session.label.clone(), at: chrono::Utc::now().timestamp() };
            let file = dir.join(format!("{sha}.json"));
            let saved = tokio::task::spawn_blocking(move || private_file(&file, &serde_json::to_vec(&note)?)).await.map_err(anyhow::Error::from).and_then(|r| r);
            saved.err().map(|e| classify(e).2)
        }
        Ok(Outcome::Cancelled) => None,
        Err(e) => Some(classify(e).2),
    };
    let _ = match failure {
        Some(message) => emit(&mut out, "error", &json!({"code": "unfinished", "message": message, "session_closed": true})).await,
        None => emit(&mut out, "turn_done", &json!({"cancelled": cancelled, "incomplete": false})).await,
    };
    app.0.sessions.close(&session.id).await;
    drop(work);
}
