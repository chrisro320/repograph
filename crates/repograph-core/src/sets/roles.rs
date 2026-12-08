use crate::{api::{FileKind, Label}, config::SetRules};

const KINDS: [(FileKind, &str, i16); 4] = [
    (FileKind::Image, "圖片", 0),
    (FileKind::Video, "影片", 10),
    (FileKind::Audio, "音訊", 20),
    (FileKind::Model, "模型", 30),
];

pub(crate) fn kind_role(id: &str) -> bool {
    KINDS.iter().any(|(kind, _, _)| kind.as_str() == id)
}
impl SetRules {
    pub fn role_definitions(&self) -> Vec<Label> {
        let mut rows: Vec<_> = self.roles.iter().map(|r| (r.cover_rank, r.id.as_str(), r.label.as_str()))
            .chain(KINDS.iter().map(|(k, label, rank)| (*rank, k.as_str(), *label))).collect();
        rows.sort_by_key(|r| r.0);
        rows.into_iter().map(|(_, id, label)| Label { id: id.into(), label: label.into() }).collect()
    }
    pub(super) fn known_role(&self, id: &str) -> bool {
        kind_role(id) || self.roles.iter().any(|r| r.id == id)
    }
}

pub(super) fn words(mut s: &str) -> impl Iterator<Item = &str> {
    std::iter::from_fn(move || {
        s = s.trim_start_matches(|c: char| !c.is_alphanumeric());
        if s.is_empty() {
            return None;
        }
        let mut lower = false;
        let end = s
            .char_indices()
            .find_map(|(i, c)| {
                let boundary = !c.is_alphanumeric() || (lower && c.is_uppercase());
                lower = c.is_lowercase();
                boundary.then_some(i)
            })
            .unwrap_or(s.len());
        let (word, tail) = s.split_at(end);
        s = tail;
        Some(word)
    })
}
pub(super) fn role_word(policy: &SetRules, word: &str) -> Option<usize> {
    policy.roles.iter().position(|r| r.words.iter().any(|w| word.eq_ignore_ascii_case(w)))
}
pub(crate) fn role<'a>(policy: &'a SetRules, stored: Option<&str>, path: &str, kind: FileKind) -> (&'a str, i16) {
    let builtin = |kind| {
        let (kind, _, rank) = KINDS.iter().find(|row| row.0 == kind).unwrap_or(&KINDS[0]);
        (kind.as_str(), *rank)
    };
    if let Some(id) = stored {
        if let Some(r) = policy.roles.iter().find(|r| r.id == id) { return (&r.id, r.cover_rank); }
        return KINDS.iter().find(|(k, _, _)| k.as_str() == id).map_or_else(|| builtin(kind), |(k, _, rank)| (k.as_str(), *rank));
    }
    if kind == FileKind::Image && !policy.roles.is_empty() {
        let stem = path.rsplit_once('.').map_or(path, |(p, _)| p);
        if let Some(r) = stem.rsplit('/').find_map(|part| words(part).filter_map(|w| role_word(policy, w)).min()).map(|i| &policy.roles[i]) {
            return (&r.id, r.cover_rank);
        }
    }
    builtin(kind)
}
