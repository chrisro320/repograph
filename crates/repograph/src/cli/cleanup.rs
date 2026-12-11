use super::json;
use anyhow::{Context, Result};
use clap::Subcommand;
use repograph_core::{
    api::*,
    catalog::CatalogStore,
    cleanup,
    config::Settings,
    refs::index::RefIndex,
    scan::{self, Repo},
};
use std::{
    io::Write,
    path::{Path, PathBuf},
    process::ExitCode,
};
#[derive(Subcommand)]
pub(super) enum CleanupCommand {
    Plan {
        #[arg(default_value = ".")]
        path: PathBuf,
        #[arg(long)]
        json: bool,
    },
    Apply {
        #[arg(default_value = ".")]
        path: PathBuf,
        #[arg(long, default_value = "")]
        reason: String,
        #[arg(long)]
        yes: bool,
        #[arg(long)]
        json: bool,
    },
}
#[derive(Subcommand)]
pub(super) enum TrashCommand {
    List {
        #[arg(default_value = ".")]
        path: PathBuf,
        #[arg(long)]
        json: bool,
    },
    Restore {
        #[arg(num_args=1..,value_name="[PATH] BATCH-ID [FILE…]")]
        args: Vec<String>,
        #[arg(long)]
        json: bool,
    },
    Purge {
        #[arg(num_args=1..=2,value_name="[PATH] BATCH-ID")]
        args: Vec<String>,
        #[arg(long)]
        confirm: String,
        #[arg(long)]
        json: bool,
    },
}
fn settings(
    root: &Path,
    cfg: Option<&Path>,
    catalog: Option<&Path>,
) -> Result<(Settings, CatalogStore)> {
    let settings = Settings::open(root, cfg, catalog)?;
    let store = CatalogStore::new(root, &settings.config.scan, catalog)?;
    Ok((settings, store))
}
fn print_plan(out: &mut impl Write, plan: &CleanupPlan) -> Result<()> {
    writeln!(out, "{}", repograph_core::tr!("cli.message_220", arg0 = plan.items.len(), arg1 = crate::outline::bytes(plan.bytes), arg2 = plan.protected, plural_arg0 = crate::outline::plural(plan.items.len(), "", "s")))?;
    for i in &plan.items {
        writeln!(
            out,
            "  [{}] {} · {}",
            i.risk,
            i.path,
            crate::outline::bytes(i.size)
        )?;
        for n in &i.notes {
            writeln!(out, "    {n}")?
        }
    }
    Ok(())
}
pub(super) fn run(
    action: CleanupCommand,
    cfg: Option<&Path>,
    catalog: Option<&Path>,
    out: &mut impl Write,
) -> Result<ExitCode> {
    let (root, as_json) = match &action {
        CleanupCommand::Plan { path, json } | CleanupCommand::Apply { path, json, .. } => {
            (scan::root(path)?, *json)
        }
    };
    let (s, store) = settings(&root, cfg, catalog)?;
    let repo = Repo::scan(root.clone(), s)?;
    let refs = RefIndex::scan_cached(&repo)?;
    let plan = cleanup::plan(&repo, &refs, &store.read()?.1)?;
    match action {
        CleanupCommand::Plan { .. } | CleanupCommand::Apply { yes: false, .. } => {
            if as_json {
                json(out, &plan)?
            } else {
                print_plan(out, &plan)?;
            }
            Ok(if matches!(action, CleanupCommand::Apply { .. }) {
                ExitCode::from(2)
            } else {
                ExitCode::SUCCESS
            })
        }
        CleanupCommand::Apply { reason, .. } => {
            let items = plan
                .items
                .into_iter()
                .filter(|i| i.risk != CleanupRisk::Protected)
                .map(|i| ConfirmedItem {
                    path: i.path,
                    sha256: i.sha256,
                    ..ConfirmedItem::default()
                })
                .collect();
            let (s, store) = settings(&root, cfg, catalog)?;
            let r = cleanup::apply(&root, s, &store, CleanupApplyInput { items, reason })?;
            if as_json {
                json(out, &r)?
            } else {
                if let Some(b) = r.batch {
                    writeln!(out, "{}", repograph_core::tr!("cli.message_221", arg0 = b.id, arg1 = b.items.len(), arg2 = crate::outline::bytes(b.bytes), plural_arg1 = crate::outline::plural(b.items.len(), "", "s")))?;
                } else {
                    writeln!(out, "{}", repograph_core::tr!("cli.message_222"))?
                }
                for p in r.skipped {
                    writeln!(out, "{}", repograph_core::tr!("cli.message_223", arg0 = p.path, arg1 = p.reason))?;
                }
            }
            Ok(ExitCode::SUCCESS)
        }
    }
}
fn location(args: &[String]) -> Result<(PathBuf, &str, &[String])> {
    let (first, rest) = args.split_first().context(repograph_core::tr!("cli.message_224"))?;
    if first.starts_with("tr-") {
        Ok((scan::root(Path::new("."))?, first, rest))
    } else {
        let (id, paths) = rest.split_first().context(repograph_core::tr!("cli.message_224"))?;
        Ok((scan::root(Path::new(first))?, id, paths))
    }
}
pub(super) fn trash(
    action: TrashCommand,
    cfg: Option<&Path>,
    catalog: Option<&Path>,
    out: &mut impl Write,
) -> Result<()> {
    match action {
        TrashCommand::List {
            path,
            json: as_json,
        } => {
            let list = cleanup::list(&scan::root(&path)?)?;
            if as_json {
                json(out, &list)?
            } else {
                writeln!(out, "{}", repograph_core::tr!("cli.message_225", arg0 = list.batches.len(), arg1 = crate::outline::bytes(list.bytes), plural_arg0 = crate::outline::plural(list.batches.len(), "", "es")))?;
                for b in &list.batches {
                    writeln!(
                        out,
                        "  {} · {} · {}",
                        b.id,
                        crate::outline::bytes(b.bytes),
                        b.reason
                    )?;
                    for f in &b.items {
                        if !b.restored.contains(&f.path) {
                            writeln!(out, "    {}", f.path)?;
                        }
                    }
                }
            }
        }
        TrashCommand::Restore {
            args,
            json: as_json,
        } => {
            let (root, id, paths) = location(&args)?;
            let (s, store) = settings(&root, cfg, catalog)?;
            let r = cleanup::restore(
                &root,
                &s,
                &store,
                RestoreInput {
                    batch_id: id.into(),
                    paths: (!paths.is_empty()).then(|| paths.to_owned()),
                },
            )?;
            if as_json {
                json(out, &r)?
            } else {
                for p in r.restored {
                    writeln!(out, "{}", repograph_core::tr!("cli.message_226", p = p))?;
                }
                for p in r.skipped {
                    writeln!(out, "{}", repograph_core::tr!("cli.message_223", arg0 = p.path, arg1 = p.reason))?;
                }
            }
        }
        TrashCommand::Purge {
            args,
            confirm,
            json: as_json,
        } => {
            let (root, id, extra) = location(&args)?;
            anyhow::ensure!(extra.is_empty(), repograph_core::tr!("cli.output_057"));
            let (_, store) = settings(&root, cfg, catalog)?;
            let id = cleanup::purge(
                &root,
                &store,
                PurgeInput {
                    batch_id: id.into(),
                    confirm,
                },
            )?;
            if as_json {
                json(out, &serde_json::json!({"purged":id}))?
            } else {
                writeln!(out, "{}", repograph_core::tr!("cli.message_227", id = id))?
            }
        }
    }
    Ok(())
}
