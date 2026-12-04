use crate::{
    api::*,
    refs::index::{RefIndex, Usage},
    scan::{FileEntry, Repo},
};

fn protected_role(role: ZoneRole) -> bool {
    matches!(
        role,
        ZoneRole::Canonical | ZoneRole::Production | ZoneRole::Code
    )
}

pub(crate) fn reasons(
    repo: &Repo,
    refs: &RefIndex,
    file: &FileEntry,
    mut used: bool,
    meta: Option<&AssetMeta>,
    patch: Option<&AssetMetaPatch>,
    hash: impl FnOnce() -> Option<crate::scan::ContentHash>,
) -> Vec<ProtectReason> {
    let protected_zone = |f: &FileEntry| {
        repo.zone(f.zone)
            .is_some_and(|(_, z)| protected_role(z.role))
    };
    let mut zone = protected_zone(file);
    for side in super::sidecars::indexed(repo, &file.path) {
        used |= refs.used(&side.path);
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
    usage: &Usage,
    reasons: &[ProtectReason],
    fields: &[ReviewField],
    git: Option<GitFileState>,
    outside_basket: usize,
    in_basket: usize,
) -> (CleanupRisk, Vec<String>) {
    let mut notes = Vec::new();
    for r in reasons {
        notes.push(
            match r {
                ProtectReason::Used => "正式內容直接引用此檔案或其附屬檔案。",
                ProtectReason::Approved => "此資產已通過審閱。",
                ProtectReason::Field(id) => fields
                    .iter()
                    .find(|f| f.id == *id)
                    .map_or(id.as_str(), |f| f.protect_label.as_str()),
                ProtectReason::ProtectedZone => "此分區保存權威文件、正式素材或程式，不可清理。",
            }
            .to_string(),
        );
    }
    if usage.via_dir > 0 {
        notes.push(format!(
            "有 {} 筆資料夾引用；請先確認整個目錄是否仍有用途。",
            usage.via_dir
        ));
    }
    if usage.ephemeral_refs > 0 {
        notes.push(format!("有 {} 筆過程檔引用。", usage.ephemeral_refs));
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
    } else if usage.via_dir > 0
        || usage.ephemeral_refs > 0
        || outside_basket == 0 && (in_basket > 0 || !tracked)
    {
        CleanupRisk::Review
    } else {
        CleanupRisk::Safe
    };
    (risk, notes)
}
