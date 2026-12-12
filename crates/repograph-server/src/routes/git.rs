use super::{files, query::Params, run};
use crate::{error::ok, security::path_guard::safe, state::App};
use axum::{
    extract::{Query, State},
    http::HeaderMap,
    response::Response,
};
use repograph_core::{api::ChangeEntry, git};
use serde::Serialize;
#[derive(Serialize)]
struct GitStatus {
    changes: Vec<ChangeEntry>,
}
pub(crate) async fn summary(State(app): State<App>) -> Response {
    run(app, |_, i| {
        Ok(ok(&git::summary(
            &i.repo.root,
            &i.repo.settings.config.scan,
        )?))
    })
    .await
}
pub(crate) async fn status(State(app): State<App>) -> Response {
    run(app, |_, i| {
        Ok(ok(&GitStatus {
            changes: git::status(&i.repo.root, &i.repo.settings.config.scan)?,
        }))
    })
    .await
}
pub(crate) async fn log(State(app): State<App>, Query(q): Query<Params>) -> Response {
    run(app, move |_, i| {
        let p = q.get("path").map(|p| safe(&i.repo, p)).transpose()?;
        let mut log = git::scoped_log(
            &i.repo.root,
            &i.repo.settings.config.scan,
            q.number("limit", 50)?,
            q.number("skip", 0)?,
            p.as_deref(),
            q.get("scope").unwrap_or("current"),
            q.get("q").unwrap_or_default(),
        )?;
        super::commit_notes::attach_cached_summaries(&i.repo.root, &mut log);
        Ok(ok(&log))
    })
    .await
}
pub(crate) async fn commit(State(app): State<App>, Query(q): Query<Params>) -> Response {
    run(app, move |_, i| {
        Ok(ok(&git::commit(
            &i.repo.root,
            &i.repo.settings.config.scan,
            q.required("sha")?,
        )?))
    })
    .await
}
pub(crate) async fn diff(State(app): State<App>, Query(q): Query<Params>) -> Response {
    run(app, move |_, i| {
        Ok(ok(&git::diff(
            &i.repo.root,
            &i.repo.settings.config.scan,
            q.get("rev").unwrap_or("WORKTREE"),
            &q.path(&i.repo)?,
        )?))
    })
    .await
}
pub(crate) async fn blob(
    State(app): State<App>,
    Query(q): Query<Params>,
    h: HeaderMap,
) -> Response {
    run(app, move |_, i| {
        let p = q.path(&i.repo)?;
        let rev = q.required("rev")?;
        if rev == "WORKTREE" {
            if !git::available(&i.repo.root)? {
                return Err(repograph_core::error::DomainError::NoGit.into());
            }
            return files::worktree(&i.repo, &p, &h, false);
        }
        let (file, id) = git::blob(&i.repo.root, rev, &p)?;
        files::raw(file, &p, Some(id), &h, false)
    })
    .await
}
