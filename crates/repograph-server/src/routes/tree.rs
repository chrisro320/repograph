use super::{query::Params, run};
use crate::{error::ok, security::path_guard::safe, state::App};
use axum::{
    extract::{Query, State},
    response::Response,
};
use repograph_core::tree;
pub(crate) async fn get(State(app): State<App>, Query(q): Query<Params>) -> Response {
    run(app, move |_, i| {
        let p = safe(&i.repo, q.get("path").unwrap_or(""))?;
        Ok(ok(&tree::children(
            &i.repo,
            &p,
            q.flag("include_noise", false)?,
        )?))
    })
    .await
}
