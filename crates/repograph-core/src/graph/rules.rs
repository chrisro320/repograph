use super::{BoundaryViolation, Violations, derive::under, rows::Row};
use crate::{api::FileKind, config::BoundaryRule};

pub(super) fn broken(rule: &BoundaryRule, row: Row<'_>) -> bool {
    rule.enabled
        && row.source.kind != FileKind::Doc
        && rule.from.iter().any(|p| under(&row.source.path, p))
        && rule.to.iter().any(|p| under(row.target, p))
        && !rule.to.iter().any(|p| under(&row.source.path, p))
}
impl Violations {
    pub(super) fn add(&mut self, rule: &BoundaryRule, row: Row<'_>, from: &str, to: &str, limit: usize) {
        self.total += 1;
        if self.items.len() < limit {
            let r = row.r;
            self.items.push(BoundaryViolation {
                rule: rule.id.clone(),
                from: r.from.clone(),
                line: r.line,
                col: r.col,
                raw: r.raw.clone(),
                kind: r.kind.clone(),
                target: r.target.clone().unwrap(),
                from_module: from.into(),
                to_module: to.into(),
            });
        }
    }
}
