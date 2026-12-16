use super::{query::Params, run};
use crate::{error::ok, state::App};
use axum::{
    extract::{Query, State},
    response::Response,
};
pub(crate) async fn get(State(app): State<App>, Query(q): Query<Params>) -> Response {
    run(app, move |_, i| {
        let path = q.media_path(&i.repo)?;
        Ok(ok(&i.refs.query(&i.repo, &path)))
    })
    .await
}

pub(crate) async fn extracts(State(app): State<App>, Query(q): Query<Params>) -> Response {
    run(app, move |_, i| {
        let path = q.path(&i.repo)?;
        let file = i.repo.file(&path).ok_or_else(|| repograph_core::error::missing(repograph_core::tr!("server.message_056")))?;
        #[derive(serde::Serialize)]
        struct Entry<'a> {
            origin: &'a repograph_core::refs::extracted::Origin,
            #[serde(flatten)]
            file: &'a repograph_core::refs::extracted::ExtractedFile,
        }
        #[derive(serde::Serialize)]
        struct Detail<'a> { path: &'a str, contributions: Vec<Entry<'a>> }
        let contributions = i.contributions.values().filter_map(|p| p.files.get(&file.path)
            .map(|f| Entry { origin: &p.origin, file: f })).collect();
        Ok(ok(&Detail { path: &path, contributions }))
    }).await
}
