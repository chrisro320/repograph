use std::{
    fs::OpenOptions,
    io::{self, BufWriter, Write},
    path::Path,
    process::ExitCode,
    sync::Arc,
};

use crate::outline;
use anyhow::{Context, Result};
use clap::Parser;
mod args;
mod classify;
mod cleanup;
mod drift;
mod packs;
mod modules;
mod sets;
mod extensions;
use args::{CatalogCommand, Cli, Command};
pub(crate) use args::ServeArgs;
use serde::Serialize;

use repograph_core::{
    api::{AssetStatus, Change, Hygiene, PlannedInput, RefMatch, TargetType},
    catalog::CatalogStore,
    config::Settings,
    hygiene::HygieneJob,
    paths::normalize,
    refs::index::RefIndex,
    scan::{self, Repo},
};

fn json(out: &mut impl Write, value: &impl Serialize) -> Result<()> {
    serde_json::to_writer(&mut *out, value)?;
    writeln!(out)?;
    Ok(())
}
fn scan(path: &Path, config: Option<&Path>, catalog: Option<&Path>) -> Result<Repo> {
    let root = scan::root(path)?;
    let settings = Settings::open(&root, config, catalog)?;
    Repo::scan(root, settings)
}
fn print_hygiene(out: &mut impl Write, h: &Hygiene, top: usize) -> Result<()> {
    let hotspots: Vec<_> = h.hotspots.iter().filter(|d| !d.noise).collect();
    writeln!(out, "Hotspots · {} directories", hotspots.len())?;
    for d in hotspots.iter().take(top) {
        writeln!(
            out,
            "  {} · {} files · {}/",
            outline::bytes(d.bytes),
            d.files,
            d.path
        )?;
    }
    let duplicates: Vec<_> = h.duplicates.iter().filter(|g| !g.noise).collect();
    writeln!(
        out,
        "\nDuplicates · {} groups · {} wasted",
        duplicates.len(),
        outline::bytes(duplicates.iter().map(|g| g.wasted).sum())
    )?;
    for g in duplicates.iter().take(top) {
        writeln!(
            out,
            "  {} · {} copies · {}",
            &g.hash[..16],
            g.paths.len(),
            outline::bytes(g.wasted)
        )?;
        for p in g.paths.iter().take(top) {
            writeln!(out, "    {p}")?;
        }
        if g.paths.len() > top {
            writeln!(out, "    … +{} paths", g.paths.len() - top)?;
        }
    }
    writeln!(
        out,
        "\nOrphan media (no exact non-ephemeral reference) · {}",
        h.orphans.len()
    )?;
    for f in h.orphans.iter().take(top) {
        writeln!(
            out,
            "  {} · {} · {} folder refs · {} ephemeral refs",
            f.path,
            outline::bytes(f.size),
            f.via_dir,
            f.ephemeral_refs
        )?;
    }
    writeln!(out, "\nBroken references · {}", h.broken.len())?;
    for r in h.broken.iter().take(top) {
        writeln!(out, "  {}:{}  {}", r.from, r.line, r.raw)?;
    }
    writeln!(out, "\nFormat mismatches · {}", h.format_mismatches.len())?;
    for m in h.format_mismatches.iter().take(top) {
        writeln!(out, "  {} · .{} contains {}", m.path, m.ext, m.detected)?;
    }
    writeln!(out, "\nNaming violations · {}", h.naming.len())?;
    for n in h.naming.iter().take(top) {
        writeln!(out, "  {} [{}]  {}", n.path, n.zone, n.rule)?;
    }
    Ok(())
}

pub fn run() -> Result<ExitCode> {
    let Cli {
        config,
        catalog,
        lang,
        command,
    } = Cli::parse();
    repograph_core::i18n::set(lang.unwrap_or_else(repograph_core::i18n::Locale::from_env));
    if let Command::Serve(args) = &command {
        crate::startup::serve(args, config.as_deref(), catalog.as_deref())?;
        return Ok(ExitCode::SUCCESS);
    }
    let config = config.as_deref();
    let mut out = BufWriter::new(io::stdout().lock());
    let mut code = ExitCode::SUCCESS;
    match command {
        Command::Serve(_) => unreachable!("handled before locking stdout"),
        Command::Extensions(action) => return extensions::run(action, config, catalog.as_deref(), &mut out),
        Command::Modules(action) => return modules::run(action, config, catalog.as_deref(), &mut out),
        Command::Drift(args) => drift::run(args, config, catalog.as_deref(), &mut out)?,
        Command::Tree {
            path,
            zone,
            depth,
            include_noise,
            json: as_json,
        } => {
            let repo = scan(&path, config, catalog.as_deref())?;
            let tree =
                repograph_core::outline::build(&repo, zone.as_deref(), depth, include_noise)?;
            if as_json {
                json(&mut out, &tree)?;
            } else {
                outline::print(&tree, &mut out)?;
            }
        }
        Command::Refs {
            target,
            repo: path,
            json: as_json,
        } => {
            let target = normalize(&target)?;
            let repo = scan(&path, config, catalog.as_deref())?;
            repo.disk(&target)?;
            let index = RefIndex::scan_cached(&repo)?;
            let refs = index.query(&repo, &target);
            if refs.ty == TargetType::Missing && refs.inbound.is_empty() {
                code = ExitCode::FAILURE;
            }
            if as_json {
                json(&mut out, &refs)?;
            } else {
                writeln!(
                    out,
                    "{} · {} inbound · {} outbound",
                    if target.is_empty() { "." } else { &target },
                    refs.inbound.len(),
                    refs.outbound.len()
                )?;
                for (how, label) in [
                    (RefMatch::Exact, "exact"),
                    (RefMatch::ViaDir, "via_dir"),
                    (RefMatch::Inside, "inside"),
                ] {
                    let mut hits = refs.inbound.iter().filter(|h| h.how == how).peekable();
                    if hits.peek().is_none() {
                        continue;
                    }
                    writeln!(out, "\nInbound · {label}")?;
                    for h in hits {
                        let r = h.reference;
                        writeln!(out, "  {}:{}  {}", r.from, r.line, r.raw)?;
                    }
                }
                if !refs.outbound.is_empty() {
                    writeln!(out, "\nOutbound")?;
                    for r in refs.outbound {
                        writeln!(
                            out,
                            "  {}:{}  {}{}",
                            r.from,
                            r.line,
                            r.raw,
                            if r.broken { "  [broken]" } else { "" }
                        )?;
                    }
                }
            }
        }
        Command::Context {
            paths,
            repo: path,
            json: as_json,
        } => {
            let repo = scan(&path, config, catalog.as_deref())?;
            let index = RefIndex::scan_cached(&repo)?;
            let packet = repograph_core::context::packet(&repo, &index, &paths)?;
            if as_json {
                json(&mut out, &packet)?;
            } else {
                for item in &packet.items {
                    let inbound = item.inbound.as_ref().map_or(0, |e| e.hard_total + e.soft_total);
                    let outbound = item.outbound.as_ref().map_or(0, |o| o.total);
                    writeln!(out, "{} · {} · {inbound} inbound · {outbound} outbound", item.path, serde_json::to_value(item.ty)?.as_str().unwrap_or(""))?;
                }
                if packet.truncated {
                    writeln!(out, "… only the first {} paths", repograph_core::context::MAX_PATHS)?;
                }
            }
        }
        Command::Hygiene {
            path,
            top,
            json: as_json,
        } => {
            let repo = Arc::new(scan(&path, config, catalog.as_deref())?);
            let refs = RefIndex::scan_cached(&repo)?;
            let h = HygieneJob::start(repo, refs)?.wait()?;
            if as_json {
                json(&mut out, &h)?;
            } else {
                print_hygiene(&mut out, &h, top)?;
            }
        }
        Command::Cleanup { action } => {
            code = cleanup::run(action, config, catalog.as_deref(), &mut out)?;
        }
        Command::Trash { action } => cleanup::trash(action, config, catalog.as_deref(), &mut out)?,
        Command::Classify { action } => {
            code = classify::run(action, config, catalog.as_deref(), &mut out)?
        }
        Command::Sets { action } => code = sets::run(action, config, catalog.as_deref(), &mut out)?,
        Command::Packs { action } => code = packs::run(action, config, catalog.as_deref(), &mut out)?,
        Command::Catalog { action } => {
            let path = match &action {
                CatalogCommand::List { path, .. } | CatalogCommand::Add { path, .. } => path,
                CatalogCommand::SetStatus { args, .. } if args.len() == 3 => Path::new(&args[0]),
                _ => Path::new("."),
            };
            let root = scan::root(path)?;
            let settings = Settings::open(&root, config, catalog.as_deref())?;
            let rules = &settings.config.scan;
            let store = CatalogStore::new(&root, rules, catalog.as_deref())?;
            match action {
                CatalogCommand::List {
                    status,
                    json: as_json,
                    ..
                } => {
                    let (_, mut file) = store.read()?;
                    let listing = file.listing(&root, rules, status)?;
                    if as_json {
                        json(&mut out, &listing)?;
                    } else {
                        writeln!(out, "Planned · {}", listing.planned.len())?;
                        for i in listing.planned {
                            let p = i.entry;
                            writeln!(
                                out,
                                "  {} [{}] {} → {}{}",
                                p.id,
                                p.status,
                                p.title,
                                p.target_path,
                                if i.fulfilled { " [fulfilled]" } else { "" }
                            )?;
                        }
                        writeln!(out, "\nCatalogued assets · {}", listing.assets.len())?;
                        for (p, a) in listing.assets {
                            writeln!(out, "  [{}] {p}", a.status)?;
                        }
                        writeln!(out, "\nCatalogued docs · {}", listing.docs.len())?;
                        for path in listing.docs.keys() {
                            writeln!(out, "  {path}")?;
                        }
                    }
                }
                CatalogCommand::Add {
                    title,
                    target,
                    category,
                    priority,
                    prompt,
                    used_in,
                    ..
                } => {
                    let (_, id) = store.update(None, |c| {
                        Ok(c.add(
                            &root,
                            &settings.config,
                            PlannedInput {
                                title,
                                category,
                                target_path: target,
                                used_in_hint: used_in,
                                prompt_brief: prompt,
                                priority,
                                note: String::new(),
                            },
                        )?
                        .id
                        .clone())
                    })?;
                    writeln!(out, "{id}")?;
                }
                CatalogCommand::SetStatus { args, note } => {
                    let target = &args[args.len() - 2];
                    let status: AssetStatus =
                        args[args.len() - 1].parse().map_err(anyhow::Error::msg)?;
                    let note = note.map_or(Change::Keep, Change::Set);
                    store.patch(None, |c| c.set_status(&root, rules, target, status, &note))?;
                    writeln!(out, "{target} · {status}")?;
                }
            }
        }
        Command::Init { path, print } => {
            let root = scan::root(&path)?;
            let destination = root.join("repograph.toml");
            if !print && destination.try_exists()? {
                anyhow::bail!("refusing to overwrite {}", destination.display());
            }
            let settings = Settings::inferred(&root)?.with_catalog(&root, catalog.as_deref())?;
            let repo = Repo::scan(root, settings)?;
            let packs = repograph_core::config::suggested_packs(&repo)?;
            let names: Vec<_> = packs.iter().map(|p| p.name.as_str()).collect();
            let mut text = format!("# use = {}\n", serde_json::to_string(&names)?);
            for pack in &packs {
                text.push_str(&format!(
                    "# {}: {}\n",
                    pack.name,
                    pack.label.lines().collect::<Vec<_>>().join(" ")
                ));
            }
            text.push_str(&toml::to_string_pretty(&repo.settings.config)?);
            if print {
                write!(out, "{text}")?;
            } else {
                let mut file = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&destination)
                    .with_context(|| {
                        format!("create {} (will not overwrite)", destination.display())
                    })?;
                file.write_all(text.as_bytes())?;
                file.sync_all()?;
                writeln!(out, "{}", destination.display())?;
            }
        }
    }
    out.flush()?;
    Ok(code)
}
