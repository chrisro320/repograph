use super::run;
use crate::{error::ok, state::App};
use axum::{extract::State, response::Response};
use repograph_core::{git, overview};
pub(crate) async fn get(State(app): State<App>) -> Response {
    run(app, |app, i| {
        let c = app.catalog(i)?.read()?.1;
        let g = if git::available(&i.repo.root)? {
            Some(git::summary(&i.repo.root, &i.repo.settings.config.scan)?)
        } else {
            None
        };
        Ok(ok(&overview::build(i, &i.hygiene.snapshot(), &c, g)?))
    })
    .await
}
