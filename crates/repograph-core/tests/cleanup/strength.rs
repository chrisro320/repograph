use super::*;
use serde_json::json;

fn fixture() -> Fixture {
    let f = Fixture::new();
    f.asset(
        "repograph.toml",
        &format!("{CONFIG}[zones.art]\npaths=['art']\nrole='production'\n"),
    );
    f
}

fn acknowledged(plan: CleanupPlan) -> CleanupApplyInput {
    let items: Vec<Value> = plan
        .items
        .iter()
        .map(|i| {
            json!({
                "path": i.path,
                "sha256": i.sha256,
                "acknowledge_reasons": i.reasons,
                "acknowledge_hard_refs": i.evidence.hard_total,
            })
        })
        .collect();
    serde_json::from_value(json!({"items": items, "reason": "確認風險"})).unwrap()
}

#[test]
fn formal_use_protects_while_informal_mentions_only_ask_for_review() {
    let f = fixture();
    for p in ["lab/a.png", "lab/b.png", "lab/c.png"] {
        f.asset(p, p);
    }
    f.asset("lab/notes.md", "![draft](a.png)\n");
    f.asset("docs/plan.md", "Draft kept in lab/a.png for now.\n");
    f.asset("guide.md", "intro\n![final](lab/b.png)\n");
    f.asset("data.json", "{\"icon\": \"lab/c.png\"}\n");
    f.basket(&["lab/a.png", "lab/b.png", "lab/c.png"]);
    let plan = f.plan();
    let [a, b, c] = plan.items.as_slice() else {
        panic!("expected three candidates")
    };
    assert_eq!(a.risk, CleanupRisk::Review);
    assert!(a.reasons.is_empty());
    assert_eq!((a.evidence.hard_total, a.evidence.soft_total), (0, 2));
    assert_eq!(
        a.evidence
            .soft
            .iter()
            .map(|r| (&*r.from, r.line, r.source))
            .collect::<Vec<_>>(),
        [
            ("docs/plan.md", 1, RefSource::Official),
            ("lab/notes.md", 1, RefSource::Informal)
        ]
    );
    assert!(a.notes.iter().any(|n| n.contains("2 筆非正式引用")));
    assert!(f.index().1.usage("lab/a.png").used);
    assert_eq!(b.reasons, [ProtectReason::Used]);
    let hard = &b.evidence.hard[0];
    assert_eq!(
        (&*hard.from, hard.line, &hard.kind, b.evidence.hard_total),
        ("guide.md", 2, &RefKind::MdImage, 1)
    );
    assert_eq!(c.reasons, [ProtectReason::Used]);
    assert_eq!(c.evidence.hard[0].kind, RefKind::Mention);
}

#[test]
fn protected_files_enter_the_basket_only_with_an_explicit_override() {
    let f = fixture();
    f.asset("art/hero.png", "hero");
    f.asset("guide.md", "![hero](art/hero.png)\n");
    let (repo, refs) = f.index();
    let add = |allow: bool| {
        let input: BulkAssetPatch = serde_json::from_value(json!({
            "paths": ["art/hero.png"],
            "patch": {"cleanup": "to_clean", "allow_protected": allow},
        }))
        .unwrap();
        f.store()
            .patch(None, |c| cleanup::patch_many(&repo, &refs, c, &input))
            .unwrap()
            .1
    };
    let refused = add(false);
    assert!(refused.updated.is_empty());
    let r = &refused.rejected[0];
    assert_eq!(r.reasons, [ProtectReason::Used, ProtectReason::ProtectedZone]);
    assert_eq!(
        (r.zone.as_deref(), r.role, r.evidence.hard_total),
        (Some("art"), Some(ZoneRole::Production), 1)
    );
    assert_eq!(&*r.evidence.hard[0].from, "guide.md");
    assert_eq!(add(true).updated, ["art/hero.png"]);
    assert_eq!(
        f.store().read().unwrap().1.assets["art/hero.png"].cleanup,
        Some(Cleanup::ToClean)
    );
}

#[test]
fn acknowledged_protection_moves_only_while_the_confirmed_risk_still_holds() {
    let f = fixture();
    f.asset("art/hero.png", "hero");
    f.asset("art/hero.png.import", "import");
    f.basket(&["art/hero.png"]);
    let plan = f.plan();
    let item = &plan.items[0];
    assert_eq!(item.reasons, [ProtectReason::ProtectedZone]);
    assert_eq!(item.evidence.hard_total, 0);
    assert!(item.notes[0].contains("只因位於正式分區"));
    assert_eq!(
        f.apply(confirm(f.plan())).unwrap().skipped[0].reason,
        SkipReason::Protected
    );

    let zone_only = acknowledged(f.plan());
    f.asset("guide.md", "![hero](art/hero.png)\n");
    assert_eq!(
        f.apply(zone_only).unwrap().skipped[0].reason,
        SkipReason::Protected
    );
    let one_link = acknowledged(f.plan());
    f.asset("credits.md", "![again](art/hero.png)\n");
    assert_eq!(
        f.apply(one_link).unwrap().skipped[0].reason,
        SkipReason::Protected
    );

    let batch = f.apply(acknowledged(f.plan())).unwrap().batch.unwrap();
    let moved = &batch.items[0];
    assert_eq!(
        moved.acknowledged_reasons,
        [ProtectReason::Used, ProtectReason::ProtectedZone]
    );
    assert_eq!(moved.sidecars, ["art/hero.png.import"]);
    assert!(!f.root().join("art/hero.png").exists());
    assert!(!f.root().join("art/hero.png.import").exists());
    let log = fs::read_to_string(f.external.path().join("cleanup-log.jsonl")).unwrap();
    let last: Value = serde_json::from_str(log.lines().last().unwrap()).unwrap();
    assert_eq!(
        last["acknowledged_reasons"],
        json!([{"path": "art/hero.png", "reasons": ["used", "protected_zone"]}])
    );
    assert_eq!(
        f.restore(&batch.id, None).unwrap().restored,
        ["art/hero.png"]
    );
    assert!(f.root().join("art/hero.png.import").is_file());
}
