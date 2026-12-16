use super::{query::Params, run};
use crate::{
    error::{bad, json_response, ok},
    state::App,
};
use anyhow::Result;
use axum::{
    body::Bytes,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode, header},
    response::Response,
};
use repograph_core::{api::*, catalog::fulfilled, index::Index};
use serde::{Serialize, de::DeserializeOwned};
pub(super) fn expected(h: &HeaderMap) -> Result<Option<&str>> {
    h.get(header::IF_MATCH)
        .map(|h| {
            h.to_str()
                .map(|s| s.trim_matches('"'))
                .map_err(|_| bad(repograph_core::tr!("server.invalid_if_match")))
        })
        .transpose()
}
pub(super) fn body<T: DeserializeOwned>(b: &Bytes) -> Result<T> {
    serde_json::from_slice(b).map_err(|e| bad(repograph_core::tr!("server.invalid_json", error = e)))
}
#[derive(Serialize)]
struct Revision {
    revision: String,
}
pub(crate) async fn list(State(app): State<App>) -> Response {
    run(app, |app, i| {
        let (revision, c) = app.read_catalog(i)?;
        let items = c
            .planned
            .iter()
            .map(|p| planned(i, p))
            .collect::<Result<_>>()?;
        Ok(ok(&PlannedList { revision, items }))
    })
    .await
}
fn planned<'a>(i: &Index, e: &'a PlannedEntry) -> Result<PlannedItem<'a>> {
    Ok(PlannedItem {
        entry: e,
        fulfilled: fulfilled(&i.repo.root, &i.repo.settings.config.scan, &e.target_path)?,
    })
}
pub(crate) async fn add(State(app): State<App>, h: HeaderMap, b: Bytes) -> Response {
    run(app, move |app, i| {
        let input = body(&b)?;
        let (revision, e) = app.catalog(i)?.update(expected(&h)?, |c| {
            c.add(&i.repo.root, &i.repo.settings.config, input).cloned()
        })?;
        Ok(json_response(
            StatusCode::CREATED,
            &WriteResult {
                revision,
                item: planned(i, &e)?,
            },
        ))
    })
    .await
}
pub(crate) async fn edit(
    State(app): State<App>,
    Path(id): Path<String>,
    h: HeaderMap,
    b: Bytes,
) -> Response {
    run(app, move |app, i| {
        let patch = body(&b)?;
        let (revision, e) = app.catalog(i)?.patch(expected(&h)?, |c| {
            c.patch_planned(&i.repo.root, &i.repo.settings.config, &id, &patch)
                .map(|e| e.map(Clone::clone))
        })?;
        Ok(ok(&WriteResult {
            revision,
            item: planned(i, &e)?,
        }))
    })
    .await
}
pub(crate) async fn remove(
    State(app): State<App>,
    Path(id): Path<String>,
    h: HeaderMap,
) -> Response {
    run(app, move |app, i| {
        let (revision, ()) = app
            .catalog(i)?
            .update(expected(&h)?, |c| c.remove_planned(&id))?;
        Ok(ok(&Revision { revision }))
    })
    .await
}
pub(crate) async fn asset(
    State(app): State<App>,
    Query(q): Query<Params>,
    h: HeaderMap,
    b: Bytes,
) -> Response {
    run(app, move |app, i| {
        let p = q.media_path(&i.repo)?;
        let patch = body(&b)?;
        let (revision, mut m) = app.catalog(i)?.patch(expected(&h)?, |c| {
            repograph_core::cleanup::patch_one(&i.repo, &i.refs, c, &p, &patch)
                .map(|e| e.map(Clone::clone))
        })?;
        i.repo.mask_void_suggestion(&p, &mut m.suggestion);
        Ok(ok(&WriteResult { revision, item: m }))
    })
    .await
}
pub(crate) async fn bulk(State(app): State<App>, h: HeaderMap, b: Bytes) -> Response {
    run(app, move |app, i| {
        let input = body(&b)?;
        let (revision, item) = app.catalog(i)?.patch(expected(&h)?, |c| {
            repograph_core::cleanup::patch_many(&i.repo, &i.refs, c, &input)
        })?;
        Ok(ok(&WriteResult { revision, item }))
    })
    .await
}
