use super::{query::Params, run};
use crate::{error::ok, state::App};
use axum::{
    extract::{Query, State},
    response::Response,
};
pub(crate) async fn get(State(app): State<App>, Query(q): Query<Params>) -> Response {
    run(app, move |_, i| {
        let path = q.path(&i.repo)?;
        Ok(ok(&i.refs.query(&i.repo, &path)))
    })
    .await
}
