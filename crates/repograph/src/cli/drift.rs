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
    writeln!(out,"已檢查 {scanned} 份文件。")?;
    if !report.complete { writeln!(out,"部分資料未能檢查。")?; }
    let mut count = 0;
    for d in &report.docs {
        if catalog.docs.get(&d.path).and_then(|m| m.drift_ack.as_ref()) == Some(&d.basis) {continue;}
        count += 1;
        writeln!(out,"{} · {}", d.title,d.path)?;
        for f in &d.findings {
            write!(out,"  第 {} 行 · ", f.line())?;
            match f {
                DriftFinding::Renamed {old_path,new_path,commit,..} => writeln!(out,"路徑已改名：{old_path} → {new_path} {}",commit.as_ref().map_or("",|c| c.short.as_str()))?,
                DriftFinding::Gone {old_path,commit,..} => writeln!(out,"路徑不存在：{old_path} {}",commit.as_ref().map_or("",|c| c.short.as_str()))?,
                DriftFinding::RemovedName {name,evidence,..} => writeln!(out,"名稱已移除：{name} · {} · {} · {}",evidence.path,evidence.commit.as_ref().map_or("尚未提交",|c| c.short.as_str()),evidence.text)?,
                DriftFinding::ChangedAfter {target,commits,lines,last,..} => writeln!(out,"引用內容可能已變更：{target} · {commits} 次提交，增刪 {lines} 行 · {}",last.short)?,
            }
        }
    }
    if count == 0 { writeln!(out,"沒有待處理的文件提醒。")?; }
    Ok(())
}
