use anyhow::Result;
use clap::Subcommand;
use repograph_core::{
    api::PackSource,
    config::{Settings, UserPacks, pack_catalog},
    scan::{self, Repo},
};
use serde_json::json;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::ExitCode,
};

#[derive(Subcommand)]
pub(super) enum Action {
    List {
        #[arg(default_value = ".")]
        path: PathBuf,
        #[arg(long)]
        json: bool,
    },
    Install {
        file: PathBuf,
        #[arg(long)]
        replace: bool,
    },
    Remove {
        name: String,
    },
}

fn source(source: PackSource) -> String {
    match source {
        PackSource::Config => repograph_core::tr!("cli.source_config"),
        PackSource::Project => repograph_core::tr!("cli.source_project"),
        PackSource::User => repograph_core::tr!("cli.source_user"),
        PackSource::Bundled => repograph_core::tr!("cli.source_bundled"),
    }
}

pub(super) fn run(action: Action, config: Option<&Path>, catalog: Option<&Path>, out: &mut impl Write) -> Result<ExitCode> {
    match action {
        Action::List { path, json } => {
            let root = scan::root(&path)?;
            let settings = Settings::open(&root, config, catalog)?;
            let enabled: Vec<String> = settings.packs.iter().map(|p| p.name.clone()).collect();
            let repo = Repo::scan(root, settings)?;
            let packs = pack_catalog(&repo)?;
            if json {
                let rows: Vec<_> = packs.iter().map(|p| json!({
                    "name": p.info.name, "label": p.info.label, "source": p.info.source, "path": p.info.path,
                    "enabled": enabled.contains(&p.info.name), "detected": p.detected,
                })).collect();
                serde_json::to_writer_pretty(&mut *out, &rows)?;
                writeln!(out)?;
            } else {
                for p in &packs {
                    let state = if enabled.contains(&p.info.name) { repograph_core::tr!("cli.enabled") } else { repograph_core::tr!("cli.disabled") };
                    writeln!(out, "{}\t{}\t{}\t{}", p.info.name, state, source(p.info.source), p.info.path.display())?;
                }
            }
        }
        Action::Install { file, replace } => {
            let text = fs::read_to_string(&file)?;
            let installed = UserPacks::open()?.install(&text, replace)?;
            writeln!(out, "{}\t{}", installed.info.name, installed.info.path.display())?;
        }
        Action::Remove { name } => {
            let packs = UserPacks::open()?;
            packs.remove(&name)?;
            writeln!(out, "{name}\t{}", packs.dir().display())?;
        }
    }
    Ok(ExitCode::SUCCESS)
}
