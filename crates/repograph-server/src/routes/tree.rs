use super::{query::Params, run};
use crate::{error::ok, state::App};
use axum::{
    extract::{Query, State},
    response::Response,
};
use repograph_core::tree;
pub(crate) async fn get(State(app): State<App>, Query(q): Query<Params>) -> Response {
    run(app, move |_, i| {
        let p = repograph_core::paths::normalize(q.get("path").unwrap_or(""))?;
        i.repo.check_tree_path(&p)?;
        Ok(ok(&tree::children(
            &i.repo,
            &p,
            q.flag("include_noise", false)?,
        )?))
    })
    .await
}
