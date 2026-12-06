use anyhow::{Result, ensure};
use clap::Subcommand;
use repograph_core::{
    api::{Scope, WriteResult, ZoneRole},
    catalog::{
        CatalogStore,
        suggestions::{self, Decision, Filter},
    },
    classify,
    config::Settings,
    index::Index,
    scan::{self, Repo},
};
use std::{
    io::{self, Write},
    path::{Path, PathBuf},
    process::ExitCode,
};
#[derive(Subcommand)]
pub(super) enum Action {
    Pending {
        #[arg(default_value = ".")]
        path: PathBuf,
        #[arg(long)]
        scope: Scope,
        #[arg(long, value_delimiter = ',')]
        roles: Vec<ZoneRole>,
        #[arg(long, default_value_t = 40)]
        limit: usize,
        #[arg(long, default_value_t = 0)]
        offset: usize,
        #[arg(long)]
        json: bool,
    },
    Submit {
        #[arg(default_value = ".")]
        path: PathBuf,
        #[arg(long)]
        by: String,
    },
    Judge {
        #[arg(default_value = ".")]
        path: PathBuf,
        #[arg(long, default_value_t = 0.8)]
        threshold: f64,
        #[arg(long)]
        expected: String,
    },
    Accept {
        #[arg(value_name = "[PATH] [FILES]...")]
        args: Vec<String>,
        #[arg(long)]
        all: bool,
        #[arg(long)]
        scope: Option<Scope>,
        #[arg(long)]
        min_confidence: Option<f64>,
    },
    Status {
        #[arg(default_value = ".")]
        path: PathBuf,
        #[arg(long)]
        json: bool,
    },
}
pub(super) fn run(
    action: Action,
    config: Option<&Path>,
    catalog: Option<&Path>,
    out: &mut impl Write,
) -> Result<ExitCode> {
    let mut first_file = 0;
    let path = match &action {
        Action::Pending { path, .. }
        | Action::Submit { path, .. }
        | Action::Judge { path, .. }
        | Action::Status { path, .. } => path.as_path(),
        Action::Accept { args, .. } => {
            if let Some(r) = args.first().filter(|p| Path::new(p).is_dir()) {
                first_file = 1;
                Path::new(r)
            } else {
                Path::new(".")
            }
        }
    };
    let root = scan::root(path)?;
    let settings = Settings::load(&root, config)?.with_catalog(&root, catalog)?;
    let store = CatalogStore::new(&root, &settings.config.scan, catalog)?;
    match action {
        Action::Submit { by, .. } => {
            let submission = serde_json::from_reader(io::stdin().lock())?;
            let repo = Repo::scan(root, settings)?;
            let result = suggestions::submit_batch(&store, None, &repo, &submission, &by)?;
            let code = if result.report.written == 0 {
                ExitCode::from(2)
            } else {
                ExitCode::SUCCESS
            };
            super::json(out, &result)?;
            return Ok(code);
        }
        Action::Judge { threshold, expected, .. } => {
            let rows: Vec<_> = serde_json::from_reader(io::stdin().lock())?;
            let repo = Repo::scan(root, settings)?;
            let result = suggestions::judge_batch(&store, &expected, &repo, &rows, threshold)?;
            super::json(out, &result)?;
            return Ok(if result.report.written == 0 { ExitCode::from(2) } else { ExitCode::SUCCESS });
        }
        Action::Accept {
            args,
            all,
            scope,
            min_confidence,
        } => {
            let paths = &args[first_file..];
            ensure!(
                all == paths.is_empty(),
                "specify either --all or file paths"
            );
            ensure!(
                min_confidence.is_none_or(|n| (0.0..=1.0).contains(&n)),
                "--min-confidence must be in [0,1]"
            );
            let repo = Repo::scan(root, settings)?;
            let (revision, item) = store.patch(None, |c| {
                suggestions::review(
                    &repo,
                    c,
                    (!all).then_some(paths),
                    Decision::Accept,
                    &Filter {
                        scope,
                        min_confidence,
                    },
                )
            })?;
            super::json(out, &WriteResult { revision, item })?;
        }
        Action::Pending {
            scope,
            roles,
            limit,
            offset,
            json,
            ..
        } => {
            let i = Index::build(root, settings)?;
            let c = store.read()?.1;
            let batch = classify::pending(&i, &c, scope, &roles, offset, limit)?;
            if json {
                super::json(out, &batch)?;
            } else {
                writeln!(
                    out,
                    "{scope} · {} items · {} remaining",
                    batch.items.len(),
                    batch.remaining
                )?;
                for item in batch.items {
                    writeln!(out, "{}  {}", item.sha256, item.path)?;
                }
            }
        }
        Action::Status { json, .. } => {
            let i = Index::build(root, settings)?;
            let c = store.read()?.1;
            let status = i.taxonomy(&c).status();
            if json {
                super::json(out, &status)?;
            } else {
                for (s, n) in [
                    (Scope::Assets, status.counts.assets),
                    (Scope::Docs, status.counts.docs),
                ] {
                    writeln!(
                        out,
                        "{s}: {} files · {} human · {} agent · {} set · {} rule · {} unclassified · {} suggested · {} need vision",
                        n.total,
                        n.human,
                        n.agent,
                        n.set,
                        n.rule,
                        n.none,
                        n.suggested,
                        n.needs_vision
                    )?;
                }
                for id in status.oversized {
                    writeln!(out, "Oversized: {id}")?;
                }
            }
        }
    }
    Ok(ExitCode::SUCCESS)
}
