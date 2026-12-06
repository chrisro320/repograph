use super::Edit;
use crate::{
    api::*,
    error::DomainError,
    paths::normalize,
    scan::{ContentHash, Repo},
};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::{borrow::Cow, collections::HashSet, time::SystemTime};

#[derive(Deserialize)]
pub struct Submission {
    items: Vec<serde_json::Value>,
}
#[derive(Deserialize)]
struct Proposal<'a> {
    path: &'a str,
    sha256: Option<ContentHash>,
    category: Option<&'a str>,
    maturity: Option<Maturity>,
    #[serde(default)]
    tags: Vec<&'a str>,
    reason: &'a str,
    confidence: f64,
    #[serde(default)]
    needs_vision: bool,
}
#[derive(Serialize)]
pub struct Rejection {
    path: String,
    error: String,
}
#[derive(Serialize, Default)]
pub struct Submitted {
    pub written: usize,
    pub requeued: Vec<String>,
    pub rejected: Vec<Rejection>,
}
#[derive(Serialize)]
pub struct SubmitResult {
    pub revision: String,
    #[serde(flatten)]
    pub report: Submitted,
}
pub fn submit_batch(
    store: &super::CatalogStore,
    expected: Option<&str>,
    repo: &Repo,
    submission: &Submission,
    by: &str,
) -> Result<SubmitResult> {
    let (revision, report) = store.patch(expected, |c| submit(repo, c, submission, by))?;
    Ok(SubmitResult { revision, report })
}
pub struct RehomeProposal {
    pub path: std::sync::Arc<str>,
    pub sha256: ContentHash,
    pub reason: String,
    pub confidence: f64,
}
pub fn save_rehome(store: &super::CatalogStore, repo: &Repo, target: &str, by: &str, rows: &[RehomeProposal]) -> Result<usize> {
    if rows.is_empty() { return Ok(0); }
    let now = timestamp(SystemTime::now());
    let (_, written) = store.patch(None, |catalog| {
        let mut written = 0;
        let owners = crate::sets::ownership(catalog);
        let eligible: Vec<_> = rows.iter().filter(|r| !owners.contains_key(r.path.as_ref())).collect();
        for r in eligible {
            let proposal = Proposal { path: &r.path, sha256: Some(r.sha256), category: Some(target), reason: &r.reason, confidence: r.confidence, maturity: None, tags: vec![], needs_vision: false };
            match record(repo, catalog, proposal, by, &now) {
                Ok(()) => written += 1,
                Err(e) if matches!(e.downcast_ref::<DomainError>(), Some(DomainError::SourceChanged(_) | DomainError::Missing(_))) => (),
                Err(e) => return Err(e),
            }
        }
        Ok(Edit { changed: written > 0, item: written })
    })?;
    Ok(written)
}
fn record(repo: &Repo, c: &mut CatalogFile, p: Proposal<'_>, by: &str, now: &str) -> Result<()> {
    let claimed = p
        .sha256
        .context("missing sha256: copy it from the work order; claim a new order if needed")?;
    let path = normalize(p.path)?;
    let scope = repo
        .file(&path)
        .and_then(|f| Scope::of(f.kind))
        .context("not an indexed asset or document")?;
    let tax = &repo.settings.config.taxonomy;
    tax.check_category(scope, p.category)?;
    ensure!(
        scope == Scope::Docs || p.maturity.is_none(),
        "maturity is for documents"
    );
    ensure!(
        scope == Scope::Assets || p.tags.is_empty(),
        "tags are for assets"
    );
    for tag in &p.tags {
        ensure!(
            tax.tags.is_empty() || tax.tags.iter().any(|t| t.id == *tag),
            "unknown tag {tag:?}"
        );
    }
    ensure!(!p.reason.trim().is_empty(), "reason must not be blank");
    ensure!(
        (0.0..=1.0).contains(&p.confidence),
        "confidence must be finite and in [0,1]"
    );
    if repo.live_hash(&path)? != claimed {
        return Err(DomainError::SourceChanged(path.into_owned()).into());
    }
    let hash = Some(claimed);
    let s = Some(Suggestion {
        sha256: hash,
        category: p.category.map(str::to_owned),
        maturity: p.maturity,
        tags: p.tags.into_iter().map(str::to_owned).collect(),
        reason: p.reason.into(),
        confidence: p.confidence,
        by: by.into(),
        at: now.into(),
        needs_vision: p.needs_vision,
    });
    let (slot, stamp) = match scope {
        Scope::Assets => {
            let m = c.assets.entry(path.into_owned()).or_default();
            m.sha256 = hash;
            (&mut m.suggestion, &mut m.updated_at)
        }
        Scope::Docs => {
            let m = c.docs.entry(path.into_owned()).or_default();
            m.sha256 = hash;
            (&mut m.suggestion, &mut m.updated_at)
        }
    };
    *slot = s;
    now.clone_into(stamp);
    Ok(())
}
pub fn submit(
    repo: &Repo,
    c: &mut CatalogFile,
    input: &Submission,
    by: &str,
) -> Result<Edit<Submitted>> {
    if by.trim().is_empty() {
        return Err(crate::error::invalid("by must not be blank"));
    }
    let mut out = Submitted::default();
    let now = timestamp(SystemTime::now());
    for row in &input.items {
        match Proposal::deserialize(row)
            .map_err(anyhow::Error::from)
            .and_then(|p| record(repo, c, p, by, &now))
        {
            Ok(()) => out.written += 1,
            Err(e) => {
                let error = match e.downcast::<DomainError>() {
                    Ok(DomainError::SourceChanged(path)) => {
                        out.requeued.push(path);
                        continue;
                    }
                    Ok(e) => e.to_string(),
                    Err(e) => e.to_string(),
                };
                out.rejected.push(Rejection {
                    path: row.get("path").and_then(|p| p.as_str()).unwrap_or("").into(),
                    error,
                });
            }
        }
    }
    Ok(Edit {
        changed: out.written > 0,
        item: out,
    })
}
#[derive(Serialize)]
pub struct Skipped {
    pub path: String,
    pub reason: &'static str,
}
#[derive(Serialize)]
#[serde(untagged)]
pub enum Reviewed {
    Accepted {
        accepted: Vec<String>,
        skipped: Vec<Skipped>,
    },
    Dismissed {
        dismissed: Vec<String>,
        skipped: Vec<Skipped>,
    },
}
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Decision {
    Accept,
    Dismiss,
}
#[derive(Default)]
pub struct Filter {
    pub scope: Option<Scope>,
    pub min_confidence: Option<f64>,
}
impl CatalogFile {
    fn suggestion(&self, scope: Scope, path: &str) -> Option<&Suggestion> {
        match scope {
            Scope::Assets => self.assets.get(path)?.suggestion.as_ref(),
            Scope::Docs => self.docs.get(path)?.suggestion.as_ref(),
        }
    }
}
pub fn review(
    repo: &Repo,
    c: &mut CatalogFile,
    paths: Option<&[String]>,
    decision: Decision,
    filter: &Filter,
) -> Result<Edit<Reviewed>> {
    let paths = paths.map(Cow::Borrowed).unwrap_or_else(|| {
        Cow::Owned(
            c.assets
                .iter()
                .filter(|(_, m)| m.suggestion.is_some())
                .map(|(p, _)| p.clone())
                .chain(
                    c.docs
                        .iter()
                        .filter(|(_, m)| m.suggestion.is_some())
                        .map(|(p, _)| p.clone()),
                )
                .collect(),
        )
    });
    let mut seen = HashSet::new();
    let mut done = Vec::new();
    let mut skipped = Vec::new();
    let now = timestamp(SystemTime::now());
    for raw in paths.iter() {
        let path = normalize(raw)?;
        if !seen.insert(path.clone()) {
            continue;
        }
        let disk = repo.disk(&path)?;
        let scope = repo
            .file(&path)
            .filter(|_| disk.is_file())
            .and_then(|f| Scope::of(f.kind));
        if scope.is_some() && filter.scope.is_some() && scope != filter.scope {
            continue;
        }
        let hash = match scope.and_then(|scope| c.suggestion(scope, &path)) {
            Some(_) => Some(repo.live_hash(&path)?),
            None => None,
        };
        let reason = match scope {
            None => Some("not_found"),
            Some(scope) => match c.suggestion(scope, &path) {
                None => Some("no_suggestion"),
                Some(s) if !s.current(hash) => Some("no_suggestion"),
                Some(s) if filter.min_confidence.is_some_and(|n| s.confidence < n) => continue,
                Some(s)
                    if decision == Decision::Accept
                        && s.category
                            .as_deref()
                            .is_some_and(|id| !repo.settings.config.taxonomy.known(scope, id)) =>
                {
                    Some("unknown_category")
                }
                Some(_) => {
                    let accept = decision == Decision::Accept;
                    let (category, source, stamp, s) = match scope {
                        Scope::Assets => {
                            let m = c.assets.get_mut(path.as_ref()).unwrap();
                            m.sha256 = hash;
                            let s = m.suggestion.take().unwrap();
                            if accept && !s.tags.is_empty() {
                                m.tags = s.tags;
                            }
                            (
                                &mut m.category,
                                &mut m.category_source,
                                &mut m.updated_at,
                                s.category,
                            )
                        }
                        Scope::Docs => {
                            let m = c.docs.get_mut(path.as_ref()).unwrap();
                            m.sha256 = hash;
                            let s = m.suggestion.take().unwrap();
                            if accept && s.maturity.is_some() {
                                m.maturity = s.maturity;
                                m.maturity_source = Some(CatalogSource::Agent);
                            }
                            (
                                &mut m.category,
                                &mut m.category_source,
                                &mut m.updated_at,
                                s.category,
                            )
                        }
                    };
                    if accept && s.is_some() {
                        *category = s;
                        *source = Some(CatalogSource::Agent);
                    }
                    stamp.clone_from(&now);
                    None
                }
            },
        };
        if let Some(reason) = reason {
            skipped.push(Skipped {
                path: path.into_owned(),
                reason,
            });
        } else {
            done.push(path.into_owned());
        }
    }
    Ok(Edit {
        changed: !done.is_empty(),
        item: match decision {
            Decision::Accept => Reviewed::Accepted {
                accepted: done,
                skipped,
            },
            Decision::Dismiss => Reviewed::Dismissed {
                dismissed: done,
                skipped,
            },
        },
    })
}
