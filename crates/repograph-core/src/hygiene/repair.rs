use crate::{
    api::{CatalogFile, FileKind, Scope},
    catalog::CatalogStore,
    cleanup::{TxEngine, TxKind, TxOperation, held_paths, sidecars},
    config::{Resolver, Settings},
    error::{DomainError, conflict, invalid},
    identity::Identity,
    index::Index,
    kinds::extension,
    media::Format,
    paths::{name, normalize},
    platform_fs::single_link,
    refs::{deps::managed, index::RefIndex, rewrite::{Edit, Editor}},
    scan::{CONTENT_LIMIT, ContentHash, FileEntry, Repo},
};
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use std::{fs::{self, File}, io::{self, Read}, path::Path};

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Repair {
    Broken { path: String, line: usize, col: usize, raw: String, new_path: String },
    Format { path: String, detected: String },
}

#[derive(Serialize)]
pub struct RepairResult { pub batch_id: String, pub label: String, pub files: usize }

fn stale() -> anyhow::Error { conflict(crate::tr!("repair.stale")) }
fn unsafe_path(path: &str) -> anyhow::Error { invalid(crate::tr!("repair.unsafe", path = path)) }

fn safe(repo: &Repo, path: &str) -> Result<()> {
    ensure!(!path.is_empty() && normalize(path)? == path && !path.chars().any(char::is_control)
        && !path.split('/').any(|p| p.eq_ignore_ascii_case(".git") || p.eq_ignore_ascii_case(".repograph"))
        && !repo.settings.is_metadata(path) && !repo.settings.config.scan.excluded(path)
        && repo.disk(path)? == repo.root.join(path), DomainError::BadPath(path.into()));
    Ok(())
}

fn writable<'a>(index: &Index, repo: &'a Repo, path: &str) -> Result<(&'a FileEntry, File)> {
    safe(repo, path)?;
    let old = index.repo.file(path).ok_or_else(stale)?;
    let f = repo.file(path).filter(|f| f.identity == old.identity).ok_or_else(stale)?;
    ensure!(managed(&index.repo, old) && managed(repo, f)
        && !matches!(name(path), ".gitignore" | ".gitattributes" | ".gitmodules" | ".ignore" | "repograph.toml")
        && repo.settings.path.as_ref() != Some(&repo.root.join(path)), unsafe_path(path));
    let input = repo.open(path)?;
    ensure!(Identity::file(&input)? == f.identity, stale());
    ensure!(!input.metadata()?.permissions().readonly() && single_link(&input)?, unsafe_path(path));
    Ok((f, input))
}

fn check_target(index: &Index, repo: &Repo, path: &str) -> Result<()> {
    safe(repo, path)?;
    if let Some(old) = index.repo.file(path) {
        let f = repo.file(path).filter(|f| f.identity == old.identity).ok_or_else(stale)?;
        ensure!(!f.private_key && repo.unchanged(f), stale());
    } else {
        ensure!(index.repo.dirs.contains_key(path) && repo.dirs.contains_key(path) && repo.root.join(path).is_dir(), stale());
    }
    Ok(())
}

fn catalog_move(repo: &Repo, catalog: &CatalogFile, path: &str, dest: &str, hash: ContentHash) -> Result<()> {
    let ambiguous = || conflict(crate::tr!("repair.catalog"));
    let held = held_paths(&repo.root)?;
    ensure!(!held.contains(path) && !held.contains(dest) && !catalog.assets.contains_key(dest)
        && !catalog.docs.contains_key(dest) && !catalog.docs.contains_key(path)
        && !catalog.planned.iter().any(|p| p.target_path == path || p.target_path == dest)
        && !catalog.sets.values().flat_map(|s| &s.members).any(|p| p == dest || p == path && !catalog.assets.contains_key(path))
        && catalog.assets.get(path).is_none_or(|m| m.sha256 == Some(hash))
        && !catalog.assets.iter().any(|(p, m)| m.sha256 == Some(hash) && repo.file(p).is_none() && !held.contains(p)), ambiguous());
    Ok(())
}

fn destination(repo: &Repo, f: &FileEntry, input: &File, detected: &str) -> Result<String> {
    let path = &f.path;
    let expected = Format::audited(extension(path)).ok_or_else(stale)?;
    let format = Format::probe(input)?.filter(|fmt| *fmt != expected && fmt.ext() == detected).ok_or_else(stale)?;
    let dest = format!("{}{}", &path[..path.len() - extension(path).len()], format.ext());
    ensure!(matches!(fs::symlink_metadata(repo.root.join(&dest)), Err(e) if e.kind() == io::ErrorKind::NotFound),
        conflict(crate::tr!("units.destination_exists", name = dest)));
    safe(repo, &dest)?;
    let settings = &repo.settings;
    let cfg = &settings.config;
    let kind = cfg.kind_override(&dest).unwrap_or_else(|| FileKind::of(&dest));
    let zone = cfg.owner(&dest).map(|(i, _)| i);
    ensure!(f.scope == Some(Scope::Assets) && f.kind.media() && kind.media()
        && cfg.classification.iter().find(|r| r.glob.is_match(&dest)).is_none_or(|r| r.scope == Scope::Assets)
        && !settings.noise(&dest, false, zone) && !settings.is_unit_manifest(path) && !settings.is_unit_manifest(&dest)
        && !cfg.project.key_docs.iter().any(|p| p == path.as_ref()) && cfg.taxonomy.guide.as_deref() != Some(path)
        && (!repo.ignores.ignored(&repo.root.join(&dest), false) || repo.ignores.included(&dest, false))
        && !repo.files.iter().any(|other| other.ordinal != f.ordinal && other.identity.inode == f.identity.inode), unsafe_path(&dest));
    ensure!(!repo.files.iter().any(|owner| sidecars::indexed(repo, &owner.path).any(|side| side.ordinal == f.ordinal)),
        invalid(crate::tr!("repair.sidecars")));
    for rule in &cfg.references.resolvers {
        if let Resolver::SidecarKey { sidecar, .. } = rule {
            for p in [path.as_ref(), dest.as_str()] {
                let side = sidecar.replace("{path}", p);
                ensure!(matches!(fs::symlink_metadata(repo.disk(&side)?), Err(e) if e.kind() == io::ErrorKind::NotFound), invalid(crate::tr!("repair.sidecars")));
            }
        }
    }
    Ok(dest)
}

struct Batch<'a> {
    index: &'a Index,
    refs: &'a RefIndex,
    stage: &'a Path,
    operations: Vec<TxOperation>,
}

impl Batch<'_> {
    fn rewrite(&mut self, repo: &Repo, editor: &Editor<'_>, path: &str, edit: Edit<'_>, target: &str) -> Result<()> {
        let (f, input) = writable(self.index, repo, path)?;
        ensure!(f.size <= CONTENT_LIMIT && !f.kind.media(), unsafe_path(path));
        let mut bytes = Vec::with_capacity(f.size as usize);
        input.take(CONTENT_LIMIT + 1).read_to_end(&mut bytes)?;
        ensure!(bytes.len() as u64 == f.size && repo.unchanged(f), stale());
        ensure!(!bytes.contains(&0), DomainError::Binary);
        let text = std::str::from_utf8(&bytes).map_err(|_| unsafe_path(path))?;
        let rewritten = editor.rewrite(text, self.refs.outbound_file(path), edit, target)?;
        let staged = self.operations.len().to_string();
        fs::write(self.stage.join(&staged), rewritten)?;
        self.operations.push(TxOperation {
            op: TxKind::Replace, target_path: path.into(), expected_from_sha: Some(ContentHash::of(&bytes).to_string()),
            staged_file: Some(staged), sidecars: vec![], derived_from: None,
        });
        Ok(())
    }
}

impl Repair {
    pub fn apply(
        &self, index: &Index, settings: Settings, store: &CatalogStore, cache: &Path,
        read_only: bool, validate_extractors: impl FnOnce(&Repo) -> Result<()>,
    ) -> Result<RepairResult> {
        ensure!(!read_only, invalid(crate::tr!("cleanup.read_only")));
        let old = &index.repo;
        let path = match self { Self::Broken { path, .. } | Self::Format { path, .. } => path.as_str() };
        safe(old, path)?;
        ensure!(old.file(path).is_some() && old.settings.path == settings.path && old.settings.same_scan_as(&settings), stale());
        let mut repo = Repo::scan_with_previous(old.root.clone(), settings, Some(old))?;
        let live = if matches!(self, Self::Format { .. }) {
            Some(RefIndex::scan_with(&repo, |_| None, Some((old, &index.refs)))?)
        } else { None };
        let refs = live.as_ref().unwrap_or(&index.refs);
        crate::thumbs::cache::ensure_outside(&old.root, cache)?;
        fs::create_dir_all(cache)?;
        let stage = tempfile::tempdir_in(cache)?;
        let mut batch = Batch { index, refs, stage: stage.path(), operations: Vec::new() };
        let engine = TxEngine::new(&old.root, read_only);
        let (batch_id, label) = match self {
            Self::Broken { line, col, raw, new_path, .. } => {
                let mut hits = index.refs.outbound_file(path).iter().filter(|r| r.broken && r.line == *line && r.col == *col && r.raw == *raw);
                let hit = hits.next().ok_or_else(stale)?;
                ensure!(hits.next().is_none() && hit.origin.is_none(), stale());
                check_target(index, &repo, new_path)?;
                batch.rewrite(&repo, &Editor::new(&repo), path, Edit::Broken(hit), new_path)?;
                let key = "repair.broken";
                (engine.commit(stage.path(), &batch.operations, &repo.settings, key)?, key)
            }
            Self::Format { detected, .. } => {
                let (f, input) = writable(index, &repo, path)?;
                let dest = destination(&repo, f, &input, detected)?;
                ensure!(old.file(&dest).is_none() && !old.dirs.contains_key(dest.as_str()), stale());
                let incoming: Vec<_> = refs.exact(path).map(|(r, _)| r).collect();
                ensure!(incoming.iter().copied().eq(index.refs.exact(path).map(|(r, _)| r)), stale());
                validate_extractors(&repo)?;
                let hash = repo.hash(f).ok_or_else(stale)?;
                let (revision, catalog) = store.read()?;
                catalog_move(&repo, &catalog, path, &dest, hash)?;
                if catalog.assets.contains_key(path) {
                    ensure!(!repo.files.iter().any(|other| other.size == f.size && other.scope == f.scope
                        && old.file(&other.path).is_none() && repo.hash(other) == Some(hash)), conflict(crate::tr!("repair.catalog")));
                }
                let mut staged = File::create_new(stage.path().join("asset"))?;
                ensure!(io::copy(&mut input.take(f.size + 1), &mut staged)? == f.size && repo.unchanged(f), stale());
                drop(staged);
                batch.operations.push(TxOperation {
                    op: TxKind::Create, target_path: dest.clone(), expected_from_sha: None, staged_file: Some("asset".into()),
                    sidecars: vec![], derived_from: Some(path.into()),
                });
                let ordinal = f.ordinal;
                refs.project_move(&mut repo, ordinal, &dest)?;
                let editor = Editor::new(&repo);
                let mut previous = None;
                for hit in incoming {
                    if previous == Some(&hit.from) { continue; }
                    batch.rewrite(&repo, &editor, &hit.from, Edit::Move(path), &dest)?;
                    previous = Some(&hit.from);
                }
                batch.operations.push(TxOperation {
                    op: TxKind::DeleteToTrash, target_path: path.into(), expected_from_sha: Some(hash.to_string()),
                    staged_file: None, sidecars: vec![], derived_from: None,
                });
                ensure!(store.read()?.0 == revision, stale());
                let key = "repair.format";
                (engine.commit_move(stage.path(), &batch.operations, &repo.settings, key)?, key)
            }
        };
        Ok(RepairResult { batch_id, label: crate::i18n::text(label, &[]), files: batch.operations.len() })
    }
}

#[cfg(test)]
mod tests;
