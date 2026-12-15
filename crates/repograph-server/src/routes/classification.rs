use super::{
    catalog::{body, expected},
    query::Params,
    run,
};
use crate::{error::ok, security::path_guard::safe, state::App};
use axum::{
    body::Bytes,
    extract::{Query, State},
    http::HeaderMap,
    response::Response,
};
use repograph_core::{
    api::WriteResult,
    catalog::suggestions::{self, Decision, Filter},
};
use serde::Deserialize;

pub(crate) async fn taxonomy(State(app): State<App>) -> Response {
    run(app, |app, i| {
        Ok(ok(&i.taxonomy(&app.read_catalog(i)?.1)))
    })
    .await
}
pub(crate) async fn units(State(app): State<App>) -> Response {
    run(app, |_, i| Ok(ok(&i.unit_list()))).await
}
pub(crate) async fn unit(State(app): State<App>, Query(q): Query<Params>) -> Response {
    run(app, move |app, i| {
        let id = safe(&i.repo, q.required("id")?)?;
        Ok(ok(&i.unit_detail(
            &app.read_catalog(i)?.1,
            &i.hygiene.view(),
            q.required("type")?,
            &id,
        )?))
    })
    .await
}
pub(crate) async fn move_unit(State(app): State<App>, h: HeaderMap, b: Bytes) -> Response {
    super::with_unit_refresh(app, move |app, i| {
        let revision = expected(&h)?.ok_or_else(|| crate::error::bad(repograph_core::tr!("server.message_071")))?;
        let input = body(&b)?;
        let (revision, id, moved) = app.catalog(i)?.move_unit(revision, i, &input)?;
        let response = ok(&WriteResult { revision, item: serde_json::json!({ "id": id }) });
        Ok((response, moved))
    }).await
}
pub(crate) async fn doc(
    State(app): State<App>,
    Query(q): Query<Params>,
    h: HeaderMap,
    b: Bytes,
) -> Response {
    run(app, move |app, i| {
        let path = q.path(&i.repo)?;
        let patch = body(&b)?;
        let (revision, mut item) = app.catalog(i)?.patch(expected(&h)?, |c| {
            c.patch_doc(&i.repo, &path, &patch)
                .map(|e| e.map(Clone::clone))
        })?;
        if item.second_opinion.as_ref().is_some_and(|o| !o.matches(item.suggestion.as_ref(), i.repo.live_hash(&path).ok())) { item.second_opinion = None; }
        i.repo.mask_void_suggestion(&path, &mut item.suggestion);
        Ok(ok(&WriteResult { revision, item }))
    })
    .await
}
#[derive(Deserialize)]
struct Paths {
    paths: Vec<String>,
}
async fn review(app: App, h: HeaderMap, b: Bytes, decision: Decision) -> Response {
    run(app, move |app, i| {
        let Paths { paths } = body(&b)?;
        let (revision, item) = app.catalog(i)?.patch(expected(&h)?, |c| {
            suggestions::review(&i.repo, c, Some(&paths), decision, &Filter::default())
        })?;
        Ok(ok(&WriteResult { revision, item }))
    })
    .await
}
pub(crate) async fn suggestion_batch(State(app): State<App>, h: HeaderMap, b: Bytes) -> Response {
    run(app, move |app, i| {
        let input: suggestions::SuggestionBatchInput = body(&b)?;
        let (revision, item) = app.catalog(i)?.patch(expected(&h)?, |c| {
            suggestions::review_batch(&i.repo, c, &input)
        })?;
        Ok(ok(&WriteResult { revision, item }))
    })
    .await
}

pub(crate) async fn accept(State(app): State<App>, h: HeaderMap, b: Bytes) -> Response {
    review(app, h, b, Decision::Accept).await
}
pub(crate) async fn dismiss(State(app): State<App>, h: HeaderMap, b: Bytes) -> Response {
    review(app, h, b, Decision::Dismiss).await
}

pub(crate) async fn submit(
    State(app): State<App>,
    Query(q): Query<Params>,
    h: HeaderMap,
    b: Bytes,
) -> Response {
    run(app, move |app, i| {
        Ok(ok(&suggestions::submit_batch(
            &app.external_writer(i)?,
            expected(&h)?,
            &i.repo,
            &body(&b)?,
            q.required("by")?,
        )?))
    })
    .await
}
