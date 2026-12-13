use super::run;
use crate::{error::ok, state::App};
use axum::{extract::State, response::Response};
use repograph_core::{git, overview};
pub(crate) async fn get(State(app): State<App>) -> Response {
    run(app, |app, i| {
        let c = app.read_catalog(i)?.1;
        let g = git::summary_if_available(&i.repo.root, &i.repo.settings.config.scan)?;
        Ok(ok(&overview::build(i, &i.hygiene.snapshot(), &c, g)?))
    })
    .await
}
