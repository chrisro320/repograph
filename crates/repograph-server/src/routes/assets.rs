use super::{query::Params, run};
use crate::{error::ok, state::App};
use axum::{
    extract::{Query, State},
    response::Response,
};
use repograph_core::{
    assets::{self, AssetQuery, OrphanClass},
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
            descendants: q.flag("descendants", defaults.descendants)?,
            suggested: q.flag("suggested", false)?,
            collapse: match q.get("sets") {
                None => false,
                Some("collapse") => true,
                _ => return Err(crate::error::bad(repograph_core::tr!("server.invalid_sets_mode"))),
            },
            suggestion: q.get("suggestion"),
            tag: q.get("tag"),
            reference: q.get("ref"),
            cleanup: q.get("cleanup"),
            text: q.get("q"),
            sort: q.get("sort"),
            include_noise: q.flag("include_noise", defaults.include_noise)?,
            orphan_class: match q.get("orphan_class") {
                None => None,
                Some("silent") => Some(OrphanClass::Silent),
                Some("indirect") => Some(OrphanClass::Indirect),
                _ => return Err(crate::error::bad(repograph_core::tr!("server.invalid_orphan_class"))),
            },
            layout: q.flag("layout", false)?,
            path_at: q.get("path_at"),
            set_at: q.get("set_at"),
            offset: q.number("offset", defaults.offset)?,
            limit: q.number("limit", defaults.limit)?,
        };
        let (revision, c) = app.read_catalog(i)?;
        Ok(ok(
            &app.0.asset_pages.page(i, &i.hygiene.view(), &c, &revision, &query)?,
        ))
    })
    .await
}
pub(crate) async fn detail(State(app): State<App>, Query(q): Query<Params>) -> Response {
    run(app, move |app, i| {
        let p = q.media_path(&i.repo)?;
        let (_, c) = app.read_catalog(i)?;
        Ok(ok(&assets::detail(
            i,
            &i.hygiene.view(),
            &c,
            &p,
            if i.repo.file(&p).is_some_and(|f| f.is_linked()) { None } else { git::last(&i.repo.root, &p)? },
        )?))
    })
    .await
}
