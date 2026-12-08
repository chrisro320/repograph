use crate::{
    api::*,
    refs::index::RefIndex,
    scan::{FileEntry, Repo},
};

const SHOWN: usize = 5;

fn protected_role(role: ZoneRole) -> bool {
    matches!(
        role,
        ZoneRole::Canonical | ZoneRole::Production | ZoneRole::Code
    )
}

fn group<'a>(repo: &'a Repo, path: &'a str) -> impl Iterator<Item = &'a str> {
    std::iter::once(path).chain(super::sidecars::indexed(repo, path).map(|s| s.path.as_ref()))
}

pub(super) fn hard_refs(repo: &Repo, refs: &RefIndex, path: &str) -> usize {
    group(repo, path).map(|p| refs.hard(p)).sum()
}

pub(crate) fn evidence(repo: &Repo, refs: &RefIndex, path: &str) -> RefEvidence {
    let mut e = RefEvidence {
        via_dir: refs.via_dir(path),
        ..RefEvidence::default()
    };
    for ephemeral in [false, true] {
        for (r, grade) in group(repo, path).flat_map(|p| refs.exact(p)) {
            if (grade.source == RefSource::Ephemeral) != ephemeral {
                continue;
            }
            let (shown, total) = if grade.hard {
                (&mut e.hard, &mut e.hard_total)
            } else {
                (&mut e.soft, &mut e.soft_total)
            };
            *total += 1;
            if shown.len() < SHOWN {
                shown.push(EvidenceRef {
                    from: r.from.clone(),
                    line: r.line,
                    kind: r.kind.clone(),
                    source: grade.source,
                    origin: r.origin.clone(),
                });
            }
        }
    }
    e
}

pub(crate) fn reasons(
    repo: &Repo,
    refs: &RefIndex,
    file: &FileEntry,
    meta: Option<&AssetMeta>,
    patch: Option<&AssetMetaPatch>,
    hash: impl FnOnce() -> Option<crate::scan::ContentHash>,
) -> Vec<ProtectReason> {
    let protected_zone = |f: &FileEntry| {
        repo.zone(f.zone)
            .is_some_and(|(_, z)| protected_role(z.role))
    };
    let mut used = refs.hard(&file.path) > 0;
    let mut zone = protected_zone(file);
    for side in super::sidecars::indexed(repo, &file.path) {
        used |= refs.hard(&side.path) > 0;
        zone |= protected_zone(side);
    }
    let approved = meta.is_some_and(|m| {
        m.effective_status(hash) == EffectiveStatus::Status(AssetStatus::Approved)
    }) || patch
        .is_some_and(|p| matches!(p.status, Change::Set(AssetStatus::Approved)));
    use ProtectReason::*;
    let mut v = Vec::new();
    for (active, reason) in [(used, Used), (approved, Approved), (zone, ProtectedZone)] {
        if active {
            v.push(reason)
        }
    }
    for field in repo
        .settings
        .config
        .review
        .fields
        .iter()
        .filter(|f| f.protects)
    {
        let active = |v: &FieldValue| match v {
            FieldValue::Bool(b) => *b,
            FieldValue::Text(s) => !s.is_empty(),
        };
        if meta
            .and_then(|m| m.fields.get(&field.id))
            .is_some_and(active)
            || patch
                .and_then(|p| p.fields.get(&field.id))
                .and_then(Option::as_ref)
                .is_some_and(active)
        {
            v.push(Field(field.id.clone()));
        }
    }
    v
}
pub(super) fn assessment(
    evidence: &RefEvidence,
    reasons: &[ProtectReason],
    fields: &[ReviewField],
    git: Option<GitFileState>,
    outside_basket: usize,
    in_basket: usize,
) -> (CleanupRisk, Vec<String>) {
    let mut notes = Vec::new();
    for r in reasons {
        notes.push(match r {
            ProtectReason::Used => format!(
                "正式內容有 {} 處直接引用此檔案或其附屬檔；移走會讓這些引用失效。",
                evidence.hard_total
            ),
            ProtectReason::Approved => "此資產已通過審閱。".into(),
            ProtectReason::Field(id) => fields
                .iter()
                .find(|f| f.id == *id)
                .map_or(id.as_str(), |f| f.protect_label.as_str())
                .into(),
            ProtectReason::ProtectedZone if evidence.hard_total == 0 => {
                "沒有正式引用，只因位於正式分區（權威文件、正式素材或程式）而受保護。".into()
            }
            ProtectReason::ProtectedZone => "此檔案位於正式分區（權威文件、正式素材或程式）。".into(),
        });
    }
    if evidence.soft_total > 0 {
        notes.push(format!(
            "有 {} 筆非正式引用（實驗、工具、封存區、過程檔，或文件中的文字提及），不算正式使用。",
            evidence.soft_total
        ));
    }
    if evidence.via_dir > 0 {
        notes.push(format!(
            "有 {} 筆資料夾引用；請先確認整個目錄是否仍有用途。",
            evidence.via_dir
        ));
    }
    if outside_basket > 0 {
        notes.push(format!("清理籃外另有 {outside_basket} 份相同內容。"));
    }
    if in_basket > 0 {
        notes.push(format!("相同內容的其他 {in_basket} 份也在清理籃中。"));
    }
    let tracked = git == Some(GitFileState::Tracked);
    notes.push(
        if tracked {
            "Git 已追蹤此檔案；可從歷史取回已提交的版本，未提交的修改不在歷史中。"
        } else {
            "Git 未追蹤此檔案，永久清除後無法從 Git 取回。"
        }
        .into(),
    );
    let risk = if !reasons.is_empty() {
        CleanupRisk::Protected
    } else if evidence.soft_total > 0
        || evidence.via_dir > 0
        || outside_basket == 0 && (in_basket > 0 || !tracked)
    {
        CleanupRisk::Review
    } else {
        CleanupRisk::Safe
    };
    (risk, notes)
}
