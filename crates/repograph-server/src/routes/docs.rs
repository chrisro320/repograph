use super::{query::Params, run};
use crate::{error::ok, state::App};
use axum::{
    extract::{Query, State},
    response::Response,
};
use repograph_core::api::DocSummary;
use serde::Serialize;
#[derive(Serialize)]
struct DocList<'a> {
    docs: Vec<DocSummary<'a>>,
}
pub(crate) async fn list(State(app): State<App>) -> Response {
    run(app, |app, i| {
        Ok(ok(&DocList {
            docs: i.doc_summaries(&app.catalog(i)?.read()?.1),
        }))
    })
    .await
}
pub(crate) async fn detail(State(app): State<App>, Query(q): Query<Params>) -> Response {
    run(app, move |app, i| {
        let p = q.path(&i.repo)?;
        let (revision, catalog) = app.catalog(i)?.read()?;
        Ok(ok(&i.doc_detail(&catalog, &revision, &p)?))
    })
    .await
}
