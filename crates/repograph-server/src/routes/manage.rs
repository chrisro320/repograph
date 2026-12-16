use super::{
    access, with_unit_refresh,
    catalog::{body, expected},
    query::Params,
    run,
};
use crate::{
    error::{Fault, classify, json_response, ok},
    state::{App, Generation},
};
use anyhow::Result;
use axum::{
    body::Bytes,
    extract::{Multipart, Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use repograph_core::{
    api::{RestoreInput, Scope, UndoResult, WriteResult},
    cleanup,
    manage::{self, MoveInput, Operation},
};
use serde_json::json;

pub(super) fn require_config(app: &App, i: &Generation) -> Result<()> {
    if !app.catalog_writable() || !app.config_writable(i.repo.settings.path.as_deref()) {
        return Err(Fault(
            StatusCode::FORBIDDEN,
            "read_only",
            repograph_core::tr!("server.message_092").into(),
        )
        .into());
    }
    Ok(())
}
fn edit(
    app: &App,
    i: &Generation,
    headers: &HeaderMap,
    scope: Scope,
    operation: Operation<'_>,
) -> Result<(Response, bool)> {
    require_config(app, i)?;
    let status = if matches!(operation, Operation::Create(_)) {
        StatusCode::CREATED
    } else {
        StatusCode::OK
    };
    let (revision, edit) = app
        .catalog(i)?
        .edit_project(expected(headers)?, |text, c| {
            manage::edit(i, c, text, scope, operation)
        })?;
    if !edit.rescan && let Some(index) = edit.index {
        app.publish_config(index);
    }
    Ok((json_response(
        status,
        &WriteResult {
            revision,
            item: edit.id.map(|id| json!({ "id": id })),
        },
    ), edit.rescan))
}
pub(crate) async fn create(State(app): State<App>, h: HeaderMap, b: Bytes) -> Response {
    with_unit_refresh(app, move |app, i| {
        edit(app, i, &h, Scope::Assets, Operation::Create(body(&b)?))
    })
    .await
}
pub(crate) async fn create_doc(State(app): State<App>, h: HeaderMap, b: Bytes) -> Response {
    with_unit_refresh(app, move |app, i| {
        edit(app, i, &h, Scope::Docs, Operation::Create(body(&b)?))
    })
    .await
}
pub(crate) async fn patch(
    State(app): State<App>,
    Query(q): Query<Params>,
    h: HeaderMap,
    b: Bytes,
) -> Response {
    with_unit_refresh(app, move |app, i| {
        edit(app, i, &h, Scope::Assets, Operation::Patch(q.required("id")?, body(&b)?))
    })
    .await
}
pub(crate) async fn delete(
    State(app): State<App>,
    Query(q): Query<Params>,
    h: HeaderMap,
) -> Response {
    with_unit_refresh(app, move |app, i| {
        edit(app, i, &h, Scope::Assets, Operation::Delete(q.required("id")?))
    })
    .await
}
pub(crate) async fn import_assets(State(app): State<App>, Query(q): Query<Params>, h: HeaderMap, mut data: Multipart) -> Response {
    use repograph_core::catalog::AssetImports;
    use tokio::io::AsyncWriteExt;
    let staged = async {
        let revision = expected(&h)?.ok_or_else(|| crate::error::bad(repograph_core::tr!("server.invalid_if_match")))?;
        let index = app.index().await?;
        let category = q.get("category").map(str::to_owned);
        index.repo.settings.config.taxonomy.check_category(Scope::Assets, category.as_deref())?;
        let mut files = AssetImports::new(&index.repo.root)?;
        let invalid = || crate::error::bad(repograph_core::tr!("import.invalid"));
        while let Some(mut field) = data.next_field().await.map_err(|_| invalid())? {
            let name = field.file_name().filter(|_| field.name() == Some("files")).ok_or_else(invalid)?;
            let mut file = tokio::fs::File::from_std(files.stage(name)?);
            while let Some(bytes) = field.chunk().await.map_err(|_| invalid())? {
                file.write_all(&bytes).await?;
            }
            file.flush().await?;
            file.sync_all().await?;
        }
        Ok::<_, anyhow::Error>((revision.to_owned(), category, files))
    }.await;
    let (revision, category, files) = match staged {
        Ok(input) => input,
        Err(error) => return classify(error).into_response(),
    };
    with_unit_refresh(app, move |app, i| {
        let (revision, paths) = app.catalog(i)?.import_assets(&revision, i, category, files)?;
        Ok((ok(&WriteResult { revision, item: json!({ "paths": paths }) }), true))
    }).await
}
pub(crate) async fn rename_asset(State(app): State<App>, h: HeaderMap, b: Bytes) -> Response {
    with_unit_refresh(app, move |app, i| {
        let revision = expected(&h)?.ok_or_else(|| crate::error::bad(repograph_core::tr!("server.message_071")))?;
        let input = body(&b)?;
        let (revision, item, moved) = app.catalog(i)?.rename_asset(revision, i, &input)?;
        Ok((ok(&WriteResult { revision, item }), moved))
    }).await
}
pub(crate) async fn move_assets(State(app): State<App>, h: HeaderMap, b: Bytes) -> Response {
    run(app, move |app, i| {
        let input: MoveInput = body(&b)?;
        let (revision, moved) = app.catalog(i)?.patch(expected(&h)?, |c| {
            manage::move_selection(&i.repo, c, &input.selection, &input.category)
        })?;
        Ok(ok(&WriteResult {
            revision,
            item: json!({ "moved": moved }),
        }))
    })
    .await
}
pub(crate) async fn key_docs(State(app): State<App>, h: HeaderMap, b: Bytes) -> Response {
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Input {
        paths: Vec<String>,
    }
    let saved = access(app.clone(), true, move |app, i| {
        require_config(app, i)?;
        let input: Input = body(&b)?;
        let (revision, paths) = app
            .catalog(i)?
            .edit_project(expected(&h)?, |text, _| manage::set_key_docs(i, text, &input.paths))?;
        Ok(ok(&WriteResult { revision, item: json!({ "paths": paths }) }))
    })
    .await;
    if saved.status().is_success() {
        app.refresh_after_move().await;
    }
    saved
}
pub(crate) async fn scan_include(State(app): State<App>, h: HeaderMap, b: Bytes) -> Response {
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Input {
        path: String,
    }
    let saved = access(app.clone(), true, move |app, i| {
        require_config(app, i)?;
        let input: Input = body(&b)?;
        let (revision, paths) = app
            .catalog(i)?
            .edit_project(expected(&h)?, |text, _| manage::include_in_scan(i, text, &input.path))?;
        Ok(ok(&WriteResult { revision, item: json!({ "include": paths }) }))
    })
    .await;
    if saved.status().is_success() {
        app.refresh_after_move().await;
    }
    saved
}
pub(crate) async fn undo(State(app): State<App>, h: HeaderMap) -> Response {
    with_unit_refresh(app, move |app, i| {
        let store = app.catalog(i)?;
        let undone = store.undo(expected(&h)?, |text| i.edited_config(text))?;
        let mut files = undone.moved_unit;
        if let Some(discard) = undone.discard {
            let restored = app.cleanup_settings().and_then(|(settings, _)| {
                cleanup::restore_undo(
                    &i.repo.root,
                    &settings,
                    &store,
                    RestoreInput { batch_id: discard.batch_id.clone(), paths: None },
                )
            });
            if let Err(error) = restored {
                store.reinstate_discard(discard);
                return Ok((classify(error).into_response(), true));
            }
            files = true;
        }
        let rescan = files || matches!(undone.prepared, Some(None));
        if let Some(Some(index)) = undone.prepared {
            app.publish_config(index);
        }
        Ok((ok(&UndoResult { revision: undone.revision, files }), rescan))
    })
    .await
}
pub(crate) async fn judge(State(app): State<App>) -> Response {
    ok(&app.0.judge.current())
}
pub(crate) async fn rehome(State(app): State<App>, b: Bytes) -> Response {
    run(app, move |app, i| {
        let job = app.0.judge.start(app, i, &body(&b)?)?;
        Ok(json_response(StatusCode::ACCEPTED, &job))
    })
    .await
}
