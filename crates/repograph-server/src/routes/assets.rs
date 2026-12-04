use super::{query::Params, run};
use crate::{error::ok, state::App};
use axum::{
    extract::{Query, State},
    response::Response,
};
use repograph_core::{
    assets::{self, AssetQuery},
    git,
};
pub(crate) async fn list(State(app): State<App>, Query(q): Query<Params>) -> Response {
    run(app, move |app, i| {
        let defaults = AssetQuery::default();
        let query = AssetQuery {
            kind: q.get("kind"),
            zone: q.get("zone"),
            status: q.get("status"),
            category: q.get("category"),
            suggested: q.flag("suggested", false)?,
            collapse: match q.get("sets") {
                None => false,
                Some("collapse") => true,
                _ => return Err(crate::error::bad("invalid sets mode")),
            },
            suggestion: q.get("suggestion"),
            tag: q.get("tag"),
            reference: q.get("ref"),
            cleanup: q.get("cleanup"),
            text: q.get("q"),
            sort: q.get("sort"),
            include_noise: q.flag("include_noise", defaults.include_noise)?,
            offset: q.number("offset", defaults.offset)?,
            limit: q.number("limit", defaults.limit)?,
        };
        let c = app.catalog(i)?.read()?.1;
        Ok(ok(&assets::page(i, &i.hygiene.view(), &c, &query)?))
    })
    .await
}
pub(crate) async fn detail(State(app): State<App>, Query(q): Query<Params>) -> Response {
    run(app, move |app, i| {
        let p = q.path(&i.repo)?;
        let c = app.catalog(i)?.read()?.1;
        Ok(ok(&assets::detail(
            i,
            &i.hygiene.view(),
            &c,
            &p,
            git::last(&i.repo.root, &p)?,
        )?))
    })
    .await
}
