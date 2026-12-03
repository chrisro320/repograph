use super::{files::raw, query::Params, run};
use crate::state::App;
use axum::{
    extract::{Query, State},
    http::HeaderMap,
    response::Response,
};
use repograph_core::thumbs::Thumbnail;
pub(crate) async fn get(State(app): State<App>, Query(q): Query<Params>, h: HeaderMap) -> Response {
    run(app, move |app, i| {
        let p = q.path(&i.repo)?;
        match app
            .0
            .thumbs
            .get(&i.repo, &app.0.cache_dir, &p, q.number("w", 320)?)?
        {
            Thumbnail::Original(file) => raw(file, &p, None, &h, true),
            Thumbnail::Cached(path) => raw(
                std::fs::File::open(&path)?,
                path.to_str().unwrap_or(""),
                None,
                &h,
                true,
            ),
        }
    })
    .await
}
