use crate::{paths::parent, scan::Repo};
use anyhow::{Context, Result, ensure};
use globset::{GlobBuilder, GlobSet, GlobSetBuilder};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Deserialize)]
#[serde(untagged)]
enum Declaration {
    List(Vec<String>),
    Rules(Rules),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Rules {
    rules: Vec<Clause>,
}

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct Clause {
    all: Vec<String>,
    any: Vec<String>,
    not: Vec<String>,
    scope: Scope,
}

#[derive(Clone, Copy, Default, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
enum Scope {
    #[default]
    Repo,
    Directory,
}

#[derive(Default, Deserialize)]
#[serde(try_from = "Declaration")]
pub(super) struct Detect(Vec<Rule>);

struct Rule {
    id: Option<usize>,
    scope: Scope,
    markers: Vec<String>,
    all: usize,
    positives: usize,
    matcher: GlobSet,
}

impl TryFrom<Declaration> for Detect {
    type Error = anyhow::Error;
    fn try_from(value: Declaration) -> Result<Self> {
        let (clauses, legacy) = match value {
            Declaration::List(any) if any.is_empty() => return Ok(Self::default()),
            Declaration::List(any) => (vec![Clause { any, ..Clause::default() }], true),
            Declaration::Rules(r) => (r.rules, false),
        };
        ensure!(!clauses.is_empty() && clauses.len() <= 1024, "pack.detect.rules 需有 1–1024 個條件。");
        let mut budget = 1024;
        let mut compiled = Vec::with_capacity(clauses.len());
        for (i, clause) in clauses.into_iter().enumerate() {
            let all = clause.all.len();
            let positives = all + clause.any.len();
            let n = positives + clause.not.len();
            ensure!(positives != 0, "pack.detect.rules[{i}] 需要至少一個 all 或 any 標記。");
            ensure!(n <= budget, "pack.detect 最多接受 1024 個標記。");
            budget -= n;
            let markers: Vec<_> = clause.all.into_iter().chain(clause.any).chain(clause.not).collect();
            let mut builder = GlobSetBuilder::new();
            for marker in &markers {
                ensure!(marker.len() <= 4096, "pack.detect 標記不得超過 4096 位元組。");
                let anchored = !legacy && marker.starts_with('/');
                let pattern = if anchored { &marker[1..] } else { marker.as_str() };
                ensure!(legacy || !pattern.split('/').any(|p| matches!(p, "" | "." | "..")) && !pattern.contains('\0'), "無效的 pack.detect 標記「{marker}」。");
                let mut glob = String::new();
                if !anchored && !pattern.is_empty() && !pattern.contains('/') {
                    glob.push_str("**/");
                }
                let wildcard = pattern.contains(['*', '?', '[', '{']);
                if wildcard {
                    glob.push_str(pattern);
                } else {
                    glob.push_str(&globset::escape(pattern));
                }
                builder.add(GlobBuilder::new(&glob).backslash_escape(wildcard).literal_separator(true).build()
                    .with_context(|| format!("無法讀取 pack.detect 樣式「{marker}」。"))?);
            }
            compiled.push(Rule { id: (!legacy).then_some(i), scope: clause.scope, markers, all, positives, matcher: builder.build()? });
        }
        Ok(Self(compiled))
    }
}

#[derive(Debug, Serialize)]
pub struct PackEvidence {
    pub rule: Option<usize>,
    pub condition: &'static str,
    pub marker: String,
    pub path: String,
}

#[derive(Default)]
struct Hits<'a> {
    all: BTreeMap<usize, &'a str>,
    any: Option<(usize, &'a str)>,
    veto: bool,
}

impl Rule {
    fn complete(&self, h: &Hits<'_>) -> bool {
        !h.veto && h.all.len() == self.all && (self.positives == self.all || h.any.is_some())
    }

    fn evidence(&self, h: &Hits<'_>) -> Vec<PackEvidence> {
        h.all.iter().map(|(&i, &p)| (i, p)).take(3 - usize::from(h.any.is_some()))
            .chain(h.any).map(|(i, path)| PackEvidence {
                rule: self.id,
                condition: if self.id.is_none() { "marker" } else if i < self.all { "all" } else { "any" },
                marker: self.markers[i].clone(),
                path: path.to_owned(),
            }).collect()
    }

    fn evaluate(&self, repo: &Repo) -> Option<Vec<PackEvidence>> {
        let mut whole_repo = Hits::default();
        let mut groups = BTreeMap::<&str, Hits<'_>>::new();
        let mut matches = Vec::new();
        for f in repo.files.iter().filter(|f| !f.git_ignored) {
            self.matcher.matches_into(f.path.as_ref(), &mut matches);
            if matches.is_empty() { continue; }
            let h = match self.scope {
                Scope::Repo => &mut whole_repo,
                Scope::Directory => groups.entry(parent(&f.path)).or_default(),
            };
            if h.veto { continue; }
            for &i in &matches {
                if i >= self.positives {
                    if self.scope == Scope::Repo { return None; }
                    h.veto = true;
                    break;
                } else if i < self.all {
                    h.all.entry(i).or_insert(&f.path);
                } else if h.any.is_none() {
                    h.any = Some((i, &f.path));
                }
            }
            if self.positives == self.markers.len() && self.complete(h) {
                return Some(self.evidence(h));
            }
        }
        std::iter::once(&whole_repo).chain(groups.values()).find(|h| self.complete(h)).map(|h| self.evidence(h))
    }
}

impl Detect {
    pub fn evidence(&self, repo: &Repo) -> Vec<PackEvidence> {
        self.0.iter().find_map(|r| r.evaluate(repo)).unwrap_or_default()
    }
}
