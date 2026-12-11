use super::{json, scan};
use anyhow::Result;
use clap::Subcommand;
use repograph_core::{
    graph::Partition,
    paths::normalize,
    plugins::{Registry, bundled_packages},
    refs::index::RefIndex,
};
use std::{
    io::Write,
    path::{Path, PathBuf},
    process::ExitCode,
    sync::Arc,
};

#[derive(Subcommand)]
pub(super) enum Command {
    Modules {
        #[arg(long, default_value = ".")]
        repo: PathBuf,
        #[arg(long)]
        scope: Option<String>,
        #[arg(long)]
        docs: bool,
        #[arg(long)]
        check: bool,
        #[arg(long)]
        json: bool,
    },
    Impact {
        target: String,
        #[arg(long, default_value = ".")]
        repo: PathBuf,
        #[arg(long)]
        include_noise: bool,
        #[arg(long)]
        json: bool,
    },
}
pub(super) fn run(
    cmd: Command,
    config: Option<&Path>,
    catalog: Option<&Path>,
    out: &mut impl Write,
) -> Result<ExitCode> {
    let path = match &cmd {
        Command::Modules { repo, .. } | Command::Impact { repo, .. } => repo,
    };
    let repo = Arc::new(scan(path, config, catalog)?);
    let refs = RefIndex::scan_cached(&repo)?;
    let partition = Partition::new(repo.clone(), refs);
    match cmd {
        Command::Modules { scope, docs, check, json: as_json, .. } => {
            let mut graph = if check && !as_json {
                partition.modules_for_check(scope.as_deref(), docs)?
            } else {
                partition.modules(scope.as_deref(), docs)?
            };
            let registry = Registry::for_project(&repo.root)?;
            let bundled = std::env::var_os("REPOGRAPH_BUNDLED_EXTENSIONS")
                .map_or_else(Vec::new, |dir| bundled_packages(&repo.root, Path::new(&dir)));
            graph.cover(&registry, &bundled, |_, _| false)?;
            if as_json {
                json(out, &graph)?;
            } else {
                for n in &graph.nodes {
                    writeln!(out, "{}", repograph_core::tr!("cli.output_042", arg0 = n.id, arg1 = n.files, plural_arg1 = crate::outline::plural(n.files, "", "s")))?;
                }
                for e in &graph.edges {
                    writeln!(out, "{}", repograph_core::tr!("cli.output_043", arg0 = e.from, arg1 = e.to, arg2 = e.refs, plural_arg2 = crate::outline::plural(e.refs, "", "s")))?;
                }
                for c in &graph.cycles {
                    writeln!(out, "{}", repograph_core::tr!("cli.output_044", arg0 = c.join(", ")))?;
                }
                for v in &graph.violations.items {
                    writeln!(out, "{}:{} → {} ({})", v.from, v.line, v.target, v.rule)?;
                }
            }
            if check && graph.violations.total > 0 {
                return Ok(ExitCode::FAILURE);
            }
        }
        Command::Impact { target, include_noise, json: as_json, .. } => {
            let path = normalize(&target)?;
            repo.disk(&path)?;
            let result = partition.impact(&path, include_noise)?;
            if as_json {
                json(out, &result)?;
            } else {
                writeln!(out, "{}", repograph_core::tr!("cli.output_045", arg0 = result.path, arg1 = result.files, plural_arg1 = crate::outline::plural(result.files, "", "s")))?;
                for (label, hop) in [(repograph_core::tr!("cli.direct"), result.direct), (repograph_core::tr!("cli.second"), result.second)] {
                    writeln!(out, "{}", repograph_core::tr!("cli.output_046", label = label, arg0 = hop.files, arg1 = hop.refs, arg2 = if hop.complete { String::new() } else { repograph_core::tr!("cli.partial") }, plural_arg0 = crate::outline::plural(hop.files, "", "s"), plural_arg1 = crate::outline::plural(hop.refs, "", "s")))?;
                    for g in hop.groups {
                        writeln!(out, "{}", repograph_core::tr!("cli.output_047", arg0 = g.label, arg1 = g.files, arg2 = g.refs, plural_arg1 = crate::outline::plural(g.files, "", "s"), plural_arg2 = crate::outline::plural(g.refs, "", "s")))?;
                        for item in g.items {
                            for line in item.lines {
                                writeln!(out, "    {}:{} → {}", item.path, line.line, line.target)?;
                            }
                        }
                    }
                }
            }
        }
    }
    Ok(ExitCode::SUCCESS)
}
