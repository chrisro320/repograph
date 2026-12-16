mod changes;
mod checks;
mod embed;
mod error;
mod extracts;
mod judge;
mod messages;
mod plugins;
mod panels;
mod previews;
mod projects;
mod routes;
mod security;
mod workspace;
pub use projects::Places;
#[cfg(target_os = "linux")]
pub use plugins::network::run_bridge;
pub use plugins::runtime;
pub use previews::{PreviewPage, render_page};
mod state;
mod topics;
use anyhow::Result;
use axum::{
    Router,
    extract::DefaultBodyLimit,
    middleware,
    routing::{get, patch, post},
};
use repograph_core::config::Settings;
use state::App;
use std::path::{Path, PathBuf};

pub const BUILD_VERSION_LABEL: &str = env!("REPOGRAPH_VERSION_LABEL");

pub fn router(
    root: PathBuf,
    config: Option<&Path>,
    catalog: Option<&Path>,
    port: u16,
    read_only: bool,
    judge: Option<&str>,
) -> Result<Router> {
    security::capture_default_locale();
    let (app, settings) = load(&root, config, catalog, port, read_only, judge)?;
    app.start_scan(Some(settings));
    Ok(project_routes(app))
}

pub fn workspace(
    root: PathBuf,
    config: Option<&Path>,
    catalog: Option<&Path>,
    port: u16,
    read_only: bool,
    judge: Option<&str>,
    places: Places,
) -> Result<Router> {
    security::capture_default_locale();
    let target = projects::Target {
        root,
        config: config.map(std::path::absolute).transpose()?,
        catalog: catalog.map(std::path::absolute).transpose()?,
        read_only,
        judge: judge.map(str::to_owned),
    };
    workspace::router(target, port, places)
}

fn load(
    root: &Path,
    config: Option<&Path>,
    catalog: Option<&Path>,
    port: u16,
    read_only: bool,
    judge: Option<&str>,
) -> Result<(App, Settings)> {
    repograph_core::cleanup::TxEngine::new(root, read_only).recover()?;
    let config = repograph_core::config::effective_config(root, config, catalog);
    let config = config.as_deref();
    let settings = Settings::load(root, config)?.with_catalog(root, catalog)?;
    let app = App::new(root.to_owned(), config, catalog, port, read_only, &settings, judge)?;
    Ok((app, settings))
}

fn project_routes(app: App) -> Router {
    Router::new()
        .route("/api/meta", get(routes::meta::get))
        .route("/api/rescan", post(routes::meta::rescan))
        .route("/api/project/config", post(routes::meta::create_config))
        .route("/api/project/key-docs", axum::routing::put(routes::manage::key_docs))
        .route("/api/project/scan-include", post(routes::manage::scan_include))
        .route("/api/project/linked-media", axum::routing::put(routes::meta::linked_media))
        .route("/api/overview", get(routes::overview::get))
        .route("/api/tree", get(routes::tree::get))
        .route("/api/file", get(routes::files::file))
        .route("/api/thumb", get(routes::thumbs::get))
        .route("/api/text", get(routes::files::text))
        .route("/api/structure", get(routes::files::structure))
        .route("/api/panels", get(routes::files::panels))
        .route("/api/preview", get(routes::files::preview))
        .route("/api/preview/frame", get(routes::files::preview_frame))
        .route("/api/refs", get(routes::refs::get))
        .route("/api/modules", get(routes::modules::get))
        .route("/api/impact", get(routes::modules::impact))
        .route("/api/modules/groups", post(routes::modules::group).delete(routes::modules::delete_group))
        .route("/api/modules/rules", post(routes::modules::rule).delete(routes::modules::delete_rule))
        .route("/api/extracts", get(routes::refs::extracts))
        .route("/api/assets", get(routes::assets::list))
        .route("/api/asset", get(routes::assets::detail))
        .route(
            "/api/sets",
            get(routes::sets::list).post(routes::sets::create),
        )
        .route(
            "/api/set",
            get(routes::sets::detail)
                .patch(routes::sets::patch)
                .delete(routes::sets::dissolve),
        )
        .route("/api/set/similar", get(routes::sets::similar))
        .route("/api/set/confirm", post(routes::sets::confirm))
        .route("/api/sets/folder", get(routes::sets::folder))
        .route("/api/sets/candidates", get(routes::sets::candidates))
        .route("/api/sets/candidates/dismiss", post(routes::sets::set_candidate_dismissal))
        .route("/api/sets/stack", post(routes::sets::stack))
        .route(
            "/api/catalog/planned",
            get(routes::catalog::list).post(routes::catalog::add),
        )
        .route(
            "/api/catalog/planned/{id}",
            patch(routes::catalog::edit).delete(routes::catalog::remove),
        )
        .route("/api/catalog/asset", patch(routes::catalog::asset))
        .route("/api/catalog/assets", patch(routes::catalog::bulk))
        .route("/api/catalog/doc", patch(routes::classification::doc))
        .route("/api/taxonomy", get(routes::classification::taxonomy))
        .route(
            "/api/taxonomy/assets",
            post(routes::manage::create)
                .patch(routes::manage::patch)
                .delete(routes::manage::delete),
        )
        .route("/api/taxonomy/docs", post(routes::manage::create_doc))
        .route("/api/assets/move", post(routes::manage::move_assets))
        .route("/api/assets/rename", post(routes::manage::rename_asset))
        .route("/api/assets/import", post(routes::manage::import_assets).layer(DefaultBodyLimit::max(2 << 30)))
        .route("/api/undo", post(routes::manage::undo))
        .route("/api/actions/plan", post(routes::changes::plan_action))
        .route("/api/imports/plan", post(routes::changes::plan_import))
        .route("/api/plans/{id}", axum::routing::delete(routes::changes::discard))
        .route("/api/plans/{id}/apply", post(routes::changes::apply))
        .route("/api/tx", get(routes::changes::last_change))
        .route("/api/tx/{id}/undo", post(routes::changes::undo))
        .route("/api/assistants/{plugin}/sessions", post(routes::assistant::open))
        .route("/api/assistant-sessions/{id}", axum::routing::delete(routes::assistant::close))
        .route("/api/assistant-sessions/{id}/turns", post(routes::assistant::turn))
        .route("/api/assistant-sessions/{id}/cancel", post(routes::assistant::cancel))
        .route("/api/assistant-topics", get(routes::assistant::topics).post(routes::assistant::create_topic))
        .route("/api/assistant-topics/{id}", patch(routes::assistant::rename_topic).delete(routes::assistant::delete_topic))
        .route("/api/assistant-topics/{id}/restore", post(routes::assistant::restore_topic))
        .route("/api/assistant-topics/{id}/messages", get(routes::assistant::topic_messages))
        .route("/api/assistant-topics/{id}/images", post(routes::assistant::upload_image).layer(DefaultBodyLimit::max(16 << 20)))
        .route("/api/assistant-topics/{id}/images/{name}", get(routes::assistant::topic_image))
        .route("/api/classify/submit", post(routes::classification::submit))
        .route("/api/judge", get(routes::manage::judge))
        .route("/api/judge/plan", post(routes::judging::plan))
        .route("/api/judge/batches", post(routes::judging::start_batch))
        .route("/api/judge/batch", get(routes::judging::batch))
        .route("/api/judge/batches/{id}/resume", post(routes::judging::resume))
        .route("/api/judge/batches/{id}/cancel", post(routes::judging::cancel))
        .route("/api/judge/disputes", get(routes::judging::disputes))
        .route("/api/judge/disputes/resolve", post(routes::judging::resolve))
        .route("/api/judge/rehome", post(routes::manage::rehome))
        .route("/api/plugins", get(routes::plugins::list).post(routes::plugins::install))
        .route("/api/plugins/{id}", get(routes::plugins::get).delete(routes::plugins::remove))
        .route("/api/plugins/{id}/enabled", axum::routing::put(routes::plugins::enable))
        .route("/api/plugins/{id}/rollback", post(routes::plugins::rollback))
        .route("/api/plugins/{id}/programs/{name}", axum::routing::put(routes::plugins::set_program).delete(routes::plugins::clear_program))
        .route("/api/packs", post(routes::plugins::install_pack))
        .route("/api/packs/{name}", axum::routing::put(routes::plugins::choose_pack).delete(routes::plugins::remove_pack))
        .route("/api/packs/{name}/copy", post(routes::plugins::copy_pack))
        .route("/api/packs/suggestions", get(routes::plugins::suggestions).put(|state, body| {
            routes::plugins::choose_pack(state, axum::extract::Path("suggestions".into()), body)
        }))
        .route("/api/packs/{name}/suggestion", axum::routing::put(routes::plugins::set_suggestion))
        .route("/api/tools", get(routes::tools::list))
        .route("/api/tools/{id}", get(routes::tools::describe))
        .route("/api/tools/{id}/models", get(routes::tools::models))
        .route(
            "/api/tools/{id}/config",
            get(routes::tools::config).put(routes::tools::save),
        )
        .route("/api/tools/{id}/test", post(routes::tools::test))
        .route("/api/tools/{id}/sources", post(routes::tools::add_source))
        .route("/api/tools/{id}/sources/{source}", patch(routes::tools::update_source).delete(routes::tools::remove_source))
        .route("/api/tools/{id}/sources/{source}/restore", post(routes::tools::restore_source))
        .route("/api/units", get(routes::classification::units))
        .route("/api/unit", get(routes::classification::unit))
        .route("/api/unit/move", post(routes::classification::move_unit))
        .route(
            "/api/suggestions/accept",
            post(routes::classification::accept),
        )
        .route(
            "/api/suggestions/dismiss",
            post(routes::classification::dismiss),
        )
        .route("/api/suggestions/batch", post(routes::classification::suggestion_batch))
        .route("/api/cleanup/plan", get(routes::cleanup::plan))
        .route("/api/cleanup/discard", post(routes::cleanup::discard))
        .route("/api/cleanup/apply", post(routes::cleanup::apply))
        .route("/api/trash", get(routes::trash::list))
        .route("/api/trash/restore", post(routes::trash::restore))
        .route("/api/trash/purge", post(routes::trash::purge))
        .route("/api/docs", get(routes::docs::list))
        .route("/api/docs/shelves", get(routes::docs::shelves))
        .route("/api/docs/page", get(routes::docs::page))
        .route("/api/docs/suggestions", get(routes::docs::suggestions))
        .route("/api/docs/content", get(routes::docs::content))
        .route("/api/drift", get(routes::drift::get))
        .route("/api/drift/dismiss", post(routes::drift::dismiss))
        .route("/api/drift/rewrite", post(routes::drift::rewrite))
        .route("/api/search", get(routes::search::get))
        .route("/api/search/excerpt", get(routes::search::excerpt))
        .route("/api/search/rerank", post(routes::search::rerank))
        .route("/api/doc", get(routes::docs::detail))
        .route("/api/hygiene", get(routes::hygiene::get))
        .route("/api/hygiene/repair", post(routes::repair::apply))
        .route("/api/hygiene/repair/batch", post(routes::repair::apply_many))
        .route("/api/hygiene/deduplicate", post(routes::deduplicate::apply))
        .route("/api/hygiene/space", get(routes::hygiene::space))
        .route("/api/hygiene/checks", get(routes::hygiene::checks))
        .route("/api/git/summary", get(routes::git::summary))
        .route("/api/git/status", get(routes::git::status))
        .route("/api/git/log", get(routes::git::log))
        .route("/api/git/commit", get(routes::git::commit))
        .route("/api/git/note", get(routes::commit_notes::note).post(routes::commit_notes::explain))
        .route("/api/git/diff", get(routes::git::diff))
        .route("/api/git/blob", get(routes::git::blob))
        .fallback(embed::frontend)
        .layer(middleware::from_fn_with_state(app.clone(), security::guard))
        .with_state(app)
}
pub async fn listen(listener: tokio::net::TcpListener, router: Router) -> std::io::Result<()> {
    use axum::serve::ListenerExt;
    let listener = listener.tap_io(|socket| {
        if let Err(e) = socket.set_nodelay(true) {
            eprintln!("repograph: TCP_NODELAY: {e}");
        }
    });
    axum::serve(listener, router).await
}
