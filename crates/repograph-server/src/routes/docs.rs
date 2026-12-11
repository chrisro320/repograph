use super::{query::Params, run};
use crate::{error::{bad, ok}, state::App};
use axum::{
    extract::{Query, State},
    response::Response,
};
use repograph_core::{api::{DocSummary, Maturity}, docs::DocScope};
use serde::Serialize;
#[derive(Serialize)]
struct DocList<'a> {
    docs: Vec<DocSummary<'a>>,
}
pub(crate) async fn list(State(app): State<App>) -> Response {
    run(app, |app, i| {
        Ok(ok(&DocList {
            docs: i.doc_summaries(&app.catalog(i)?.read()?.1),
        }))
    })
    .await
}
pub(crate) async fn shelves(State(app): State<App>) -> Response {
    run(app, |app, i| Ok(ok(&i.doc_shelves(&app.catalog(i)?.read()?.1)))).await
}
pub(crate) async fn content(State(app): State<App>, Query(q): Query<Params>) -> Response {
    run(app, move |app, i| {
        let plugins = app.0.plugins.registry.sections(repograph_core::plugins::Point::Extractor, |manifest| Some(&manifest.name))?;
        let texts = i.extracts.texts();
        let mut matches = i.docs.search(q.get("q").unwrap_or(""), &texts, 20);
        for item in &mut matches {
            if let Some(id) = item.source && let Some((_, _, name)) = plugins.iter().find(|(plugin, _, _)| plugin == id) {
                item.source = Some(name.get());
            }
        }
        Ok(ok(&serde_json::json!({"matches": matches})))
    })
    .await
}

fn maturity(q: &Params) -> anyhow::Result<Option<Option<Maturity>>> {
    match q.get("maturity") {
        None => Ok(None),
        Some("none") => Ok(Some(None)),
        Some(value) => Ok(Some(Some(value.parse().map_err(bad)?))),
    }
}

pub(crate) async fn page(State(app): State<App>, Query(q): Query<Params>) -> Response {
    run(app, move |app, i| {
        let scope = match q.get("scope").unwrap_or("all") {
            "all" => DocScope::All,
            "uncategorized" => DocScope::Uncategorized,
            "category" => DocScope::Category(q.required("id")?),
            "unit" => DocScope::Unit(q.required("id")?),
            "removed" => DocScope::Removed(q.required("id")?),
            "suggested" => DocScope::Suggested(q.required("id")?),
            _ => return Err(bad(repograph_core::tr!("server.invalid_doc_scope"))),
        };
        let page = q.number("page", 1)?;
        if page == 0 {
            return Err(bad(repograph_core::tr!("server.page_positive")));
        }
        let (revision, catalog) = app.catalog(i)?.read()?;
        Ok(ok(&i.doc_page(&catalog, &revision, scope, maturity(&q)?, page)))
    }).await
}

pub(crate) async fn suggestions(State(app): State<App>, Query(q): Query<Params>) -> Response {
    #[derive(Serialize)]
    struct Batch<'a> {
        paths: Vec<&'a str>,
        revision: String,
    }
    run(app, move |app, i| {
        let (revision, catalog) = app.catalog(i)?.read()?;
        let paths = i.doc_suggestion_paths(&catalog, q.required("id")?, maturity(&q)?);
        Ok(ok(&Batch { paths, revision }))
    }).await
}

pub(crate) async fn detail(State(app): State<App>, Query(q): Query<Params>) -> Response {
    run(app, move |app, i| {
        let p = q.path(&i.repo)?;
        let (revision, catalog) = app.catalog(i)?.read()?;
        Ok(ok(&i.doc_detail(&catalog, &revision, &p)?))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn doc_maturity_query_distinguishes_all_from_unset() {
        let parse = |value: serde_json::Value| {
            maturity(&serde_json::from_value(value).unwrap())
        };
        assert_eq!(parse(serde_json::json!({})).unwrap(), None);
        assert_eq!(parse(serde_json::json!({"maturity":"none"})).unwrap(), Some(None));
        assert_eq!(parse(serde_json::json!({"maturity":"settled"})).unwrap(), Some(Some(Maturity::Settled)));
        assert!(parse(serde_json::json!({"maturity":"unknown"})).is_err());
    }
}
