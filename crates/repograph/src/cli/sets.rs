use anyhow::Result;
use clap::Subcommand;
use repograph_core::{
    api::{Change, SetConfirmInput},
    catalog::CatalogStore,
    config::Settings,
    scan::{self, Repo},
    sets,
    thumbs::{cache, fingerprints::FingerprintIndex},
};
use std::{
    io::{self, Write},
    path::{Path, PathBuf},
    process::ExitCode,
};

#[derive(Subcommand)]
pub(super) enum Action {
    /// Find structural and visual clues for subjects spanning media and folders; never edits the catalog.
    Candidates {
        #[arg(default_value = ".")]
        path: PathBuf,
        /// Include media hidden by the gallery's noise filter.
        #[arg(long)]
        include_noise: bool,
        #[arg(long)]
        json: bool,
    },
    /// Read proposed sets from stdin and record valid proposals in one catalog transaction.
    Propose {
        #[arg(default_value = ".")]
        path: PathBuf,
        #[arg(long)]
        by: String,
        /// Reject proposals whose members already belong to any proposed or confirmed set.
        #[arg(long)]
        unowned_only: bool,
    },
    List {
        #[arg(default_value = ".")]
        path: PathBuf,
        #[arg(long)]
        json: bool,
    },
    Confirm {
        id: String,
        #[arg(long)]
        category: Option<String>,
        #[arg(long, default_value = ".")]
        repo: PathBuf,
    },
    Dissolve {
        id: String,
        #[arg(long, default_value = ".")]
        repo: PathBuf,
    },
}
pub(super) fn run(
    action: Action,
    config: Option<&Path>,
    catalog: Option<&Path>,
    out: &mut impl Write,
) -> Result<ExitCode> {
    let path = match &action {
        Action::Candidates { path, .. }
        | Action::Propose { path, .. }
        | Action::List { path, .. } => path,
        Action::Confirm { repo, .. } | Action::Dissolve { repo, .. } => repo,
    };
    let root = scan::root(path)?;
    let settings = Settings::load(&root, config)?.with_catalog(&root, catalog)?;
    let store = CatalogStore::new(&root, &settings.config.scan, catalog)?;
    match action {
        Action::Candidates {
            json,
            include_noise,
            ..
        } => {
            let c = store.read()?.1;
            let repo = Repo::scan(root, settings)?;
            let prints = FingerprintIndex::build(&repo, &cache::location(&repo.root)?);
            let batch = sets::candidates(&repo, &c, include_noise, &prints);
            if json {
                super::json(out, &batch)?;
            } else {
                for item in batch.items {
                    writeln!(
                        out,
                        "{} · {} files · {}",
                        item.key,
                        item.paths.len(),
                        item.clues.join("; ")
                    )?;
                }
            }
        }
        Action::Propose {
            by, unowned_only, ..
        } => {
            let input = serde_json::from_reader(io::stdin().lock())?;
            let repo = Repo::scan(root, settings)?;
            let (_, report) = store.patch(None, |c| {
                if unowned_only {
                    sets::propose_unowned(&repo, c, &input, &by)
                } else {
                    sets::propose(&repo, c, &input, &by)
                }
            })?;
            super::json(out, &report)?;
            if report.written == 0 {
                return Ok(ExitCode::from(2));
            }
        }
        Action::List { json, .. } => {
            let (rev, c) = store.read()?;
            let repo = Repo::scan(root, settings)?;
            let list = sets::list(&repo, &c, &rev, None, None);
            if json {
                super::json(out, &list)?;
            } else {
                for s in list.items {
                    writeln!(
                        out,
                        "{} [{}] {} · {} files",
                        s.info.id, s.info.state, s.info.title, s.size
                    )?;
                }
            }
        }
        Action::Confirm { id, category, .. } => {
            let input = SetConfirmInput {
                category: category.map_or(Change::Keep, |c| Change::Set(Some(c))),
            };
            let repo = Repo::scan(root, settings)?;
            let (rev, ()) = store.patch(None, |c| sets::confirm(&repo, c, &id, &input))?;
            writeln!(out, "{id} · confirmed · {rev}")?;
        }
        Action::Dissolve { id, .. } => {
            let (rev, ()) = store.update(None, |c| sets::dissolve(c, &id))?;
            writeln!(out, "{id} · dissolved · {rev}")?;
        }
    }
    Ok(ExitCode::SUCCESS)
}
