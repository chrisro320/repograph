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
    run(app, |_, i| {
        Ok(ok(&DocList {
            docs: i.docs.summaries(&i.repo, &i.refs),
        }))
    })
    .await
}
pub(crate) async fn detail(State(app): State<App>, Query(q): Query<Params>) -> Response {
    run(app, move |_, i| {
        let p = q.path(&i.repo)?;
        Ok(ok(&i.docs.detail(&i.repo, &i.refs, &p)?))
    })
    .await
}
