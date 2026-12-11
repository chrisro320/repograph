use anyhow::Result;
use repograph_core::{catalog::CatalogStore, config::Settings, drift::{DriftFinding, report}, index::Index, plugins::{Point, Registry}, refs::extracted::{self, Cached, Contribution, Contributions, Origin}, scan, thumbs::cache};
use std::{collections::BTreeMap, io::Write, path::{Path, PathBuf}, sync::Arc};

#[derive(clap::Args)]
pub(super) struct Args {
    #[arg(long, default_value=".")] repo: PathBuf,
    #[arg(long)] doc: Option<String>,
    #[arg(long)] json: bool,
}
fn cached(index: Index) -> Result<Index> {
    let repo = &index.repo;
    let registry = Registry::for_project(&repo.root)?;
    let mut contributions = Contributions::new();
    for (plugin_id,revision,section) in registry.sections(Point::Extractor, |m| m.extractor.as_ref())? {
        let dir = extracted::cache_dir(&cache::location(&repo.root)?,&plugin_id,&revision);
        if !dir.try_exists()? { continue; }
        let mut files = BTreeMap::new();
        for f in extracted::eligible(repo,&section) {
            if dir.join(f.path.as_ref()).try_exists()? && let Some(hash) = repo.hash(f) && let Cached::Hit(Some(row)) = extracted::load_cache(&dir,&f.path,&hash.to_string())? { files.insert(f.path.clone(),row); }
        }
        if !files.is_empty() { contributions.insert(plugin_id.clone(),Arc::new(Contribution {origin:Arc::new(Origin {plugin_id,revision}),files})); }
    }
    Ok(if contributions.is_empty() {index} else {index.with_contributions(contributions)})
}
pub(super) fn run(args:Args, config:Option<&Path>, catalog:Option<&Path>, out:&mut impl Write) -> Result<()> {
    let root = scan::root(&args.repo)?;
    let settings = Settings::open(&root,config,catalog)?;
    let store = CatalogStore::new(&root,&settings.config.scan,catalog)?;
    let index = cached(Index::build(root,settings)?)?;
    let doc = args.doc.as_deref().map(repograph_core::paths::normalize).transpose()?;
    let report = report(&index,doc.as_deref(),&Default::default())?;
    let (_,catalog) = store.read()?;
    if args.json { return super::json(out,&report.visible(&catalog,doc.as_deref())); }
    let scanned = index.repo.files.iter().filter(|f| f.kind == repograph_core::api::FileKind::Doc && repograph_core::refs::deps::managed(&index.repo,f) && doc.as_deref().is_none_or(|p| p == f.path.as_ref())).count();
    writeln!(out, "{}", repograph_core::tr!("cli.message_228", scanned = scanned, plural_scanned = crate::outline::plural(scanned, "", "s")))?;
    if !report.complete { writeln!(out,"{}",repograph_core::tr!("cli.message_229"))?; }
    let mut count = 0;
    for d in &report.docs {
        if catalog.docs.get(&d.path).and_then(|m| m.drift_ack.as_ref()) == Some(&d.basis) {continue;}
        count += 1;
        writeln!(out,"{} · {}", d.title,d.path)?;
        for f in &d.findings {
            write!(out, "{}", repograph_core::tr!("cli.message_230", arg0 = f.line()))?;
            match f {
                DriftFinding::Renamed {old_path,new_path,commit,..} => writeln!(out, "{}", repograph_core::tr!("cli.message_231", old_path = old_path, new_path = new_path, arg0 = commit.as_ref().map_or("",|c| c.short.as_str())))?,
                DriftFinding::Gone {old_path,commit,..} => writeln!(out, "{}", repograph_core::tr!("cli.message_232", old_path = old_path, arg0 = commit.as_ref().map_or("",|c| c.short.as_str())))?,
                DriftFinding::RemovedName {name,evidence,..} => writeln!(out, "{}", repograph_core::tr!("cli.message_233", name = name, arg0 = evidence.path, arg1 = evidence.commit.as_ref().map_or_else(|| repograph_core::tr!("cli.message_234"), |c| c.short.clone()), arg2 = evidence.text))?,
                DriftFinding::ChangedAfter {target,commits,lines,last,..} => writeln!(out, "{}", repograph_core::tr!("cli.message_235", target = target, commits = commits, lines = lines, arg0 = last.short, plural_commits = crate::outline::plural(*commits, "", "s"), plural_lines = crate::outline::plural(*lines, "", "s")))?,
            }
        }
    }
    if count == 0 { writeln!(out,"{}",repograph_core::tr!("cli.message_236"))?; }
    Ok(())
}
