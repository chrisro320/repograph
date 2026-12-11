use super::*;
use axum::extract::Query;
use repograph_core::{api::{CatalogSource, Suggestion, WriteResult}, catalog::Edit};
use std::collections::HashSet;

#[derive(Deserialize)]
pub(crate) struct Filter { kind: Option<Scope>, offset: Option<usize>, limit: Option<usize> }
#[derive(Deserialize)]
struct Choice { kind: Scope, path: String, sha256: ContentHash, category: String }
#[derive(Deserialize)]
struct Choices { items: Vec<Choice> }
fn first(s: &Suggestion) -> Answer { Answer { category:s.category.clone(),confidence:s.confidence,model:s.model.clone().unwrap_or_else(||s.by.clone()),reason:s.reason.clone() } }
pub(crate) async fn disputes(State(app): State<App>, Query(q): Query<Filter>) -> Response {
    super::super::run(app, move |app,i| {
        let c = app.catalog(i)?.read()?.1;
        let mut found: Vec<_> = i.judge_population(&c).filter_map(|(f,kind,cl)| {
            if q.kind.is_some_and(|k|k != kind) || cl.category.is_some() { return None; }
            let s = cl.suggestion?; let o = c.opinion(kind,&f.path,s,||i.repo.hash(f));
            s.disputed(o).then_some((f,kind,s,o))
        }).collect();
        found.sort_unstable_by(|a,b|a.0.path.cmp(&b.0.path));
        let total = found.len();
        let items:Vec<_> = found.into_iter().skip(q.offset.unwrap_or(0)).take(q.limit.unwrap_or(100).min(500)).filter_map(|(f,kind,s,o)| {
            let display = |a: Answer| { let label = a.category.as_ref().and_then(|id| i.repo.settings.config.taxonomy.nodes(kind).iter().find(|n| &n.id == id)).map(|n|n.label.get());
                json!({"category":a.category,"label":label,"reason":a.reason,"model":a.model,"confidence":a.confidence}) };
            Some(json!({"kind":kind,"path":f.path,"title":title(i,&f.path),"sha256":i.repo.hash(f)?,"first":display(first(s)),"second":o.map(|o|display(Answer{category:o.category.clone(),confidence:o.confidence,model:o.model.clone(),reason:o.reason.clone().unwrap_or_default()}))}))
        }).collect();
        Ok(ok(&json!({"items":items,"total":total})))
    }).await
}
pub(crate) async fn resolve(State(app): State<App>, b: Bytes) -> Response {
    super::super::run(app, move |app,i| {
        writable(app)?;
        let input: Choices = body(&b)?;
        if input.items.is_empty() { return Err(bad(repograph_core::tr!("server.message_179"))); }
        let (revision, placed) = app.catalog(i)?.patch(None, |c| {
            let pending:HashSet<_> = i.judge_population(c).filter_map(|(f,k,cl)| { let s = cl.suggestion?; (cl.category.is_none() && s.disputed(c.opinion(k,&f.path,s,||i.repo.hash(f)))).then_some((k,f.path.as_ref())) }).collect();
            let mut seen = HashSet::new();
            for v in &input.items {
                if !pending.contains(&(v.kind,v.path.as_str())) || i.repo.live_hash(&v.path).ok() != Some(v.sha256) { return Err(conflict(repograph_core::tr!("server.message_180"))); }
                if !seen.insert(v.path.as_str()) { return Err(bad(repograph_core::tr!("server.message_181"))); }
                i.repo.settings.config.taxonomy.check_category(v.kind,Some(&v.category))?;
            }
            let at = now();
            for v in &input.items {
                let (cat,src,s,o,sha,updated) = match v.kind {
                    Scope::Assets => { let m = c.assets.get_mut(&v.path).expect("suggestion"); (&mut m.category,&mut m.category_source,&mut m.suggestion,&mut m.second_opinion,&mut m.sha256,&mut m.updated_at) }
                    Scope::Docs => { let m = c.docs.get_mut(&v.path).expect("suggestion"); (&mut m.category,&mut m.category_source,&mut m.suggestion,&mut m.second_opinion,&mut m.sha256,&mut m.updated_at) }
                };
                *cat = Some(v.category.clone()); *src = Some(CatalogSource::Human); *s = None; *o = None; *sha = Some(v.sha256); updated.clone_from(&at);
            }
            Ok(Edit::new(input.items.len(),true))
        })?;
        Ok(ok(&WriteResult { revision,item:json!({"placed":placed}) }))
    }).await
}
