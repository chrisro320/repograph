use super::{
    catalog::{body, expected},
    query::Params,
    run,
};
use crate::{
    error::{bad, json_response, ok},
    state::{App, Generation},
};
use anyhow::Result;
use axum::{
    body::Bytes,
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
    response::Response,
};
use repograph_core::{api::*, catalog::Edit, error::conflict, sets};
use std::collections::HashSet;

pub(crate) async fn list(State(app): State<App>, Query(q): Query<Params>) -> Response {
    run(app, move |app, i| {
        let state = q
            .get("state")
            .filter(|s| !s.is_empty())
            .map(str::parse)
            .transpose()
            .map_err(bad)?;
        let (revision, c) = app.read_catalog(i)?;
        Ok(ok(&sets::list(&i.repo, &c, &revision, state, q.get("q"))))
    })
    .await
}
pub(crate) async fn detail(State(app): State<App>, Query(q): Query<Params>) -> Response {
    run(app, move |app, i| {
        let (revision, c) = app.read_catalog(i)?;
        Ok(ok(&sets::detail(
            i,
            &i.hygiene.view(),
            &c,
            &revision,
            q.required("id")?,
        )?))
    })
    .await
}
pub(crate) async fn similar(State(app): State<App>, Query(q): Query<Params>) -> Response {
    run(app, move |app, i| {
        let (revision, c) = app.read_catalog(i)?;
        Ok(ok(&sets::similar(
            i,
            &i.hygiene.view(),
            &c,
            &revision,
            &i.fingerprints.view(),
            q.required("id")?,
            q.number("limit", 24)?,
        )?))
    })
    .await
}
pub(crate) async fn folder(State(app): State<App>, Query(q): Query<Params>) -> Response {
    run(app, move |app, i| {
        let (revision, c) = app.read_catalog(i)?;
        let path = q.media_path(&i.repo)?;
        Ok(ok(&sets::folder_preview(
            i,
            &i.hygiene.view(),
            &c,
            &revision,
            &path,
        )?))
    })
    .await
}
pub(crate) async fn candidates(State(app): State<App>) -> Response {
    run(app, |app, i| {
        let (revision, catalog) = app.read_catalog(i)?;
        let prints = i.fingerprints.view();
        let ready = prints.is_ready();
        let mut items = Vec::new();
        if ready {
            for mut group in sets::candidates(&i.repo, &catalog, false, &prints).items {
                group.paths.sort_unstable();
                let key = sets::membership_key(group.paths.iter().copied());
                if catalog.dismissed_folder_sets.contains(&key) {
                    continue;
                }
                let members = group.paths.into_iter().map(|path| {
                    let file = i.repo.file(path).expect("indexed candidate");
                    SetCandidateMember { path, kind: file.kind, mtime: timestamp(file.mtime), size: file.size }
                }).collect();
                items.push(SetCandidateGroup { key, title: group.key, clues: group.clues, members });
            }
        }
        Ok(ok(&SetCandidateReview { revision: &revision, ready, items }))
    })
    .await
}
pub(crate) async fn set_candidate_dismissal(State(app): State<App>, h: HeaderMap, b: Bytes) -> Response {
    run(app, move |app, i| {
        let SetCandidateDismissalInput { key, dismissed } = body(&b)?;
        let (revision, ()) = app.catalog(i)?.patch(expected(&h)?, |c| sets::set_candidate_dismissal(c, &key, dismissed))?;
        Ok(ok(&serde_json::json!({ "revision": revision })))
    })
    .await
}
fn write_detail<I: AsRef<str>>(
    app: &App,
    i: &Generation,
    h: &HeaderMap,
    status: StatusCode,
    edit: impl Fn(&mut CatalogFile) -> Result<Edit<Option<I>>>,
) -> Result<Response> {
    let (revision, c, id) = app.catalog(i)?.patch_snapshot(expected(h)?, edit)?;
    let h = i.hygiene.view();
    let item = id
        .as_ref()
        .map(|id| sets::detail(i, &h, &c, &revision, id.as_ref()))
        .transpose()?;
    Ok(json_response(
        status,
        &WriteResult {
            revision: revision.as_str(),
            item,
        },
    ))
}
pub(crate) async fn create(State(app): State<App>, Query(q): Query<Params>, h: HeaderMap, b: Bytes) -> Response {
    run(app, move |app, i| {
        let input: SetCreateInput = body(&b)?;
        let unowned = q.flag("unowned", false)?.then(|| {
            let mut paths: Vec<_> = input.paths.iter().map(String::as_str).collect();
            paths.sort_unstable();
            let key = sets::membership_key(paths.iter().copied());
            (key, paths.into_iter().collect::<HashSet<_>>())
        });
        write_detail(app, i, &h, StatusCode::CREATED, |c| {
            if let Some((key, paths)) = &unowned
                && (c.dismissed_folder_sets.contains(key)
                    || c.sets.values().any(|s| s.members.iter().any(|p| paths.contains(p.as_str()))))
            {
                return Err(conflict(repograph_core::tr!("server.message_070")));
            }
            sets::create(&i.repo, c, &input).map(|edit| edit.map(Some))
        })
    })
    .await
}
pub(crate) async fn stack(State(app): State<App>, h: HeaderMap, b: Bytes) -> Response {
    run(app, move |app, i| {
        let input = body(&b)?;
        let (revision, catalog, id) = app.catalog(i)?.patch_snapshot(expected(&h)?, |c| sets::stack(i, c, &input))?;
        let set = &catalog.sets[&id];
        Ok(ok(&WriteResult {
            revision: &revision,
            item: SetStackResult { id: &id, title: &set.info.title, size: set.members.len() },
        }))
    })
    .await
}
pub(crate) async fn patch(
    State(app): State<App>,
    Query(q): Query<Params>,
    h: HeaderMap,
    b: Bytes,
) -> Response {
    run(app, move |app, i| {
        let id = q.required("id")?;
        let input = body(&b)?;
        write_detail(app, i, &h, StatusCode::OK, |c| {
            sets::patch(&i.repo, c, id, &input).map(|edit| edit.map(|kept| kept.then_some(id)))
        })
    })
    .await
}
pub(crate) async fn confirm(
    State(app): State<App>,
    Query(q): Query<Params>,
    h: HeaderMap,
    b: Bytes,
) -> Response {
    run(app, move |app, i| {
        let id = q.required("id")?;
        let input = body(&b)?;
        write_detail(app, i, &h, StatusCode::OK, |c| {
            sets::confirm(&i.repo, c, id, &input)
                .map(|edit| edit.map(|()| Some(id)))
        })
    })
    .await
}
pub(crate) async fn dissolve(
    State(app): State<App>,
    Query(q): Query<Params>,
    h: HeaderMap,
) -> Response {
    run(app, move |app, i| {
        let id = q.required("id")?;
        let (revision, ()) = app
            .catalog(i)?
            .update(expected(&h)?, |c| sets::dissolve_indexed(&i.repo, c, [id]))?;
        Ok(ok(&serde_json::json!({"revision": revision})))
    })
    .await
}
