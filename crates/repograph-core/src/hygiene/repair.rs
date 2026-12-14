use crate::{
    api::{CatalogFile, FileKind, Ref, RefKind, Scope},
    catalog::CatalogStore,
    cleanup::{TxEngine, TxKind, TxOperation, held_paths, sidecars},
    config::{Resolver, Settings},
    error::{DomainError, conflict, invalid},
    identity::Identity,
    index::Index,
    kinds::extension,
    media::Format,
    paths::{collision_key, name, normalize},
    platform_fs::single_link,
    refs::{deps::managed, index::RefIndex, rewrite::{Edit, Editor}},
    scan::{CONTENT_LIMIT, ContentHash, FileEntry, Repo},
};
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use std::{collections::{BTreeMap, HashSet}, fs::{self, File}, io::{self, Read}, path::Path};

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Repair {
    Broken { path: String, line: usize, col: usize, raw: String, new_path: String },
    Format { path: String, detected: String },
    Unlink { path: String, line: usize, col: usize, raw: String },
}

#[derive(Serialize)]
pub struct RepairResult { pub batch_id: String, pub label: String, pub files: usize }

#[derive(Serialize)]
pub struct RepairSkip { pub path: String, pub reason: String }

#[derive(Serialize)]
pub struct RepairBatch { #[serde(flatten)] pub change: RepairResult, pub repaired: usize, pub skipped: Vec<RepairSkip> }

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

fn catalog_move(repo: &Repo, catalog: &CatalogFile, held: &HashSet<String>, path: &str, dest: &str, hash: ContentHash) -> Result<()> {
    let ambiguous = || conflict(crate::tr!("repair.catalog"));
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
    fn render(&self, repo: &Repo, editor: &Editor<'_>, path: &str, edits: &[(Edit<'_>, &str)]) -> Result<(String, String)> {
        let (f, input) = writable(self.index, repo, path)?;
        ensure!(f.size <= CONTENT_LIMIT && !f.kind.media(), unsafe_path(path));
        let mut bytes = Vec::with_capacity(f.size as usize);
        input.take(CONTENT_LIMIT + 1).read_to_end(&mut bytes)?;
        ensure!(bytes.len() as u64 == f.size && repo.unchanged(f), stale());
        ensure!(!bytes.contains(&0), DomainError::Binary);
        let text = std::str::from_utf8(&bytes).map_err(|_| unsafe_path(path))?;
        Ok((ContentHash::of(&bytes).to_string(), editor.rewrite(text, self.refs.outbound_file(path), edits)?))
    }

    fn rewrite(&mut self, repo: &Repo, editor: &Editor<'_>, path: &str, edits: &[(Edit<'_>, &str)]) -> Result<()> {
        let (sha, rewritten) = self.render(repo, editor, path, edits)?;
        let staged = self.operations.len().to_string();
        fs::write(self.stage.join(&staged), rewritten)?;
        self.operations.push(TxOperation {
            op: TxKind::Replace, target_path: path.into(), expected_from_sha: Some(sha),
            staged_file: Some(staged), sidecars: vec![], derived_from: None,
        });
        Ok(())
    }
}

#[derive(Default)]
struct Skips { list: Vec<(usize, RepairSkip)>, first: Option<(usize, anyhow::Error)> }

impl Skips {
    fn add(&mut self, index: usize, path: &str, error: anyhow::Error) {
        self.list.push((index, RepairSkip { path: path.into(), reason: error.to_string() }));
        if self.first.as_ref().is_none_or(|(first, _)| index < *first) { self.first = Some((index, error)); }
    }
    fn add_all(&mut self, indices: impl IntoIterator<Item = usize>, path: &str, error: anyhow::Error) {
        let reason = error.to_string();
        let mut error = Some(error);
        for index in indices { self.add(index, path, error.take().unwrap_or_else(|| invalid(reason.clone()))); }
    }
    fn fail(self) -> anyhow::Error { self.first.map_or_else(stale, |(_, error)| error) }
    fn into_list(mut self) -> Vec<RepairSkip> {
        self.list.sort_by_key(|(index, _)| *index);
        self.list.into_iter().map(|(_, skip)| skip).collect()
    }
}

struct Moved<'a> { index: usize, path: &'a str, dest: String, ordinal: usize, hash: ContentHash, meta: bool, incoming: Vec<&'a Ref>, staged: String }

type Edits<'a> = BTreeMap<&'a str, Vec<(usize, (Edit<'a>, &'a str))>>;

impl Repair {
    fn path(&self) -> &str { match self { Self::Broken { path, .. } | Self::Format { path, .. } | Self::Unlink { path, .. } => path } }

    pub fn apply(
        &self, index: &Index, settings: Settings, store: &CatalogStore, cache: &Path,
        read_only: bool, validate_extractors: impl FnOnce(&Repo) -> Result<()>,
    ) -> Result<RepairResult> {
        Self::apply_all(std::slice::from_ref(self), index, settings, store, cache, read_only, validate_extractors).map(|done| done.change)
    }

    pub fn apply_all(
        requests: &[Self], index: &Index, settings: Settings, store: &CatalogStore, cache: &Path,
        read_only: bool, validate_extractors: impl FnOnce(&Repo) -> Result<()>,
    ) -> Result<RepairBatch> {
        ensure!(!read_only, invalid(crate::tr!("cleanup.read_only")));
        let format = matches!(requests.first(), Some(Self::Format { .. }));
        ensure!(!requests.is_empty() && requests.iter().all(|r| matches!(r, Self::Format { .. }) == format), invalid(crate::tr!("repair.mixed")));
        let old = &index.repo;
        ensure!(old.settings.path == settings.path && old.settings.same_scan_as(&settings), stale());
        let mut skips = Skips::default();
        let requests: Vec<(usize, &Self)> = requests.iter().enumerate().filter(|(n, request)| {
            let path = request.path();
            let known = safe(old, path).and_then(|()| if old.file(path).is_some() { Ok(()) } else { Err(stale()) });
            known.map_err(|e| skips.add(*n, path, e)).is_ok()
        }).collect();
        if requests.is_empty() { return Err(skips.fail()); }
        let mut repo = Repo::scan_with_previous(old.root.clone(), settings, Some(old))?;
        let live = if format { Some(RefIndex::scan_with(&repo, |_| None, Some((old, &index.refs)))?) } else { None };
        let refs = live.as_ref().unwrap_or(&index.refs);
        crate::thumbs::cache::ensure_outside(&old.root, cache)?;
        fs::create_dir_all(cache)?;
        let stage = tempfile::tempdir_in(cache)?;
        let mut batch = Batch { index, refs, stage: stage.path(), operations: Vec::new() };
        let engine = TxEngine::new(&old.root, read_only);
        let (batch_id, key, repaired) = if format {
            validate_extractors(&repo)?;
            let (revision, catalog) = store.read()?;
            let held = held_paths(&repo.root)?;
            let mut moves: Vec<Moved<'_>> = Vec::new();
            let mut sources = HashSet::new();
            let probe = Editor::new(&repo);
            for &(n, request) in &requests {
                let Self::Format { path, detected } = request else { continue };
                let attempt = (|| -> Result<Moved<'_>> {
                    ensure!(!moves.iter().any(|m| m.path == path), stale());
                    let (f, input) = writable(index, &repo, path)?;
                    let dest = destination(&repo, f, &input, detected)?;
                    ensure!(old.file(&dest).is_none() && !old.dirs.contains_key(dest.as_str()), stale());
                    ensure!(!moves.iter().any(|m| collision_key(&m.dest) == collision_key(&dest)),
                        conflict(crate::tr!("units.destination_exists", name = dest)));
                    let incoming: Vec<_> = refs.exact(path).map(|(r, _)| r).collect();
                    ensure!(incoming.iter().copied().eq(index.refs.exact(path).map(|(r, _)| r)), stale());
                    for hit in &incoming {
                        if !sources.contains(&hit.from) {
                            let (source, _) = writable(index, &repo, &hit.from)?;
                            ensure!(source.size <= CONTENT_LIMIT && !source.kind.media(), unsafe_path(&hit.from));
                        }
                        ensure!(probe.replacement(hit, &dest, &Edit::Move(path)).is_some(),
                            invalid(crate::tr!("repair.unresolved", path = hit.from, line = hit.line)));
                    }
                    let hash = repo.hash(f).ok_or_else(stale)?;
                    catalog_move(&repo, &catalog, &held, path, &dest, hash)?;
                    let meta = catalog.assets.contains_key(path.as_str());
                    if meta {
                        ensure!(!repo.files.iter().any(|other| other.size == f.size && other.scope == f.scope
                            && old.file(&other.path).is_none() && repo.hash(other) == Some(hash)), conflict(crate::tr!("repair.catalog")));
                    }
                    ensure!(!moves.iter().any(|m| m.hash == hash && (m.meta || meta)), conflict(crate::tr!("repair.catalog")));
                    let staged = format!("asset-{n}");
                    let mut copy = File::create_new(stage.path().join(&staged))?;
                    ensure!(io::copy(&mut input.take(f.size + 1), &mut copy)? == f.size && repo.unchanged(f), stale());
                    Ok(Moved { index: n, path, dest, ordinal: f.ordinal, hash, meta, incoming, staged })
                })();
                match attempt {
                    Ok(moved) => {
                        sources.extend(moved.incoming.iter().map(|hit| hit.from.clone()));
                        moves.push(moved);
                    }
                    Err(e) => skips.add(n, path, e),
                }
            }
            drop(probe);
            loop {
                if moves.is_empty() { return Err(skips.fail()); }
                let projected: Vec<_> = moves.iter().map(|m| (m.ordinal, m.dest.as_str())).collect();
                let shadowing = refs.project_moves(&mut repo, &projected)?;
                if shadowing.is_empty() { break; }
                for (position, error) in shadowing.into_iter().rev() {
                    let m = moves.remove(position);
                    skips.add(m.index, m.path, error);
                }
            }
            batch.operations.extend(moves.iter().map(|m| TxOperation {
                op: TxKind::Create, target_path: m.dest.clone(), expected_from_sha: None, staged_file: Some(m.staged.clone()),
                sidecars: vec![], derived_from: Some(m.path.into()),
            }));
            let editor = Editor::new(&repo);
            let mut edits: BTreeMap<&str, Vec<(Edit<'_>, &str)>> = BTreeMap::new();
            for m in &moves {
                for hit in &m.incoming {
                    let list = edits.entry(&*hit.from).or_default();
                    if !list.iter().any(|(_, dest)| *dest == m.dest) { list.push((Edit::Move(m.path), &m.dest)); }
                }
            }
            for (source, list) in &edits { batch.rewrite(&repo, &editor, source, list)?; }
            batch.operations.extend(moves.iter().map(|m| TxOperation {
                op: TxKind::DeleteToTrash, target_path: m.path.into(), expected_from_sha: Some(m.hash.to_string()),
                staged_file: None, sidecars: vec![], derived_from: None,
            }));
            ensure!(store.read()?.0 == revision, stale());
            let key = "repair.format";
            (engine.commit_move(stage.path(), &batch.operations, &repo.settings, key)?, key, moves.len())
        } else {
            let editor = Editor::new(&repo);
            let mut edits: Edits<'_> = BTreeMap::new();
            for &(n, request) in &requests {
                let (path, line, col, raw, new_path) = match request {
                    Self::Broken { path, line, col, raw, new_path } => (path, line, col, raw, Some(new_path.as_str())),
                    Self::Unlink { path, line, col, raw } => (path, line, col, raw, None),
                    Self::Format { .. } => continue,
                };
                let attempt = (|| -> Result<(Edit<'_>, &str)> {
                    let mut hits = index.refs.outbound_file(path).iter().filter(|r| r.broken && r.line == *line && r.col == *col && r.raw == *raw);
                    let hit = hits.next().ok_or_else(stale)?;
                    ensure!(hits.next().is_none() && hit.origin.is_none(), stale());
                    ensure!(!edits.get(path.as_str()).is_some_and(|list| list.iter().any(|(_, (edit, _))|
                        matches!(edit, Edit::Broken(seen) | Edit::Unlink(seen) if *seen == hit))), stale());
                    let unresolved = || invalid(crate::tr!("repair.unresolved", path = path, line = line));
                    let Some(new_path) = new_path else {
                        ensure!(hit.kind == RefKind::MdLink, unresolved());
                        return Ok((Edit::Unlink(hit), ""));
                    };
                    check_target(index, &repo, new_path)?;
                    ensure!(editor.replacement(hit, new_path, &Edit::Broken(hit)).is_some(), unresolved());
                    Ok((Edit::Broken(hit), new_path))
                })();
                match attempt {
                    Ok(edit) => edits.entry(path).or_default().push((n, edit)),
                    Err(e) => skips.add(n, path, e),
                }
            }
            let mut repaired = 0;
            for (source, list) in &edits {
                let mut accepted: Vec<_> = list.iter().map(|(n, edit)| (*n, *edit)).collect();
                if accepted.len() > 1 && batch.render(&repo, &editor, source, &accepted.iter().map(|(_, edit)| *edit).collect::<Vec<_>>()).is_err() {
                    accepted.retain(|(n, edit)| batch.render(&repo, &editor, source, std::slice::from_ref(edit))
                        .map_err(|e| skips.add(*n, source, e)).is_ok());
                }
                if accepted.is_empty() { continue; }
                let chosen: Vec<_> = accepted.iter().map(|(_, edit)| *edit).collect();
                match batch.rewrite(&repo, &editor, source, &chosen) {
                    Ok(()) => repaired += chosen.len(),
                    Err(e) => skips.add_all(accepted.iter().map(|(n, _)| *n), source, e),
                }
            }
            if batch.operations.is_empty() { return Err(skips.fail()); }
            let key = "repair.broken";
            (engine.commit(stage.path(), &batch.operations, &repo.settings, key)?, key, repaired)
        };
        let change = RepairResult { batch_id, label: crate::i18n::text(key, &[]), files: batch.operations.len() };
        Ok(RepairBatch { change, repaired, skipped: skips.into_list() })
    }
}

#[cfg(test)]
mod tests;
