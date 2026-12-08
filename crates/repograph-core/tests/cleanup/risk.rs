use super::*;

#[test]
fn risk_distinguishes_duplicates_folder_pointers_and_ephemeral_refs() {
    let f = Fixture::new();
    f.asset("lab/a.png", "copy");
    f.asset("lab/b.png", "copy");
    f.asset("lab/unique.png", "different");
    f.basket(&["lab/a.png", "lab/unique.png"]);
    let plan = f.plan();
    assert_eq!(plan.items[0].risk, CleanupRisk::Safe);
    assert_eq!(plan.items[0].duplicates, ["lab/b.png"]);
    assert_eq!(plan.items[1].risk, CleanupRisk::Review);
    f.asset("guide.md", "[folder](lab/)");
    f.asset(".tasks/note.md", "![tile](../lab/a.png)");
    let plan = f.plan();
    assert_eq!(plan.items[0].risk, CleanupRisk::Review);
    let notes = plan.items[0].notes.join(" ");
    for text in ["相同內容", "資料夾", "過程檔", "Git"] {
        assert!(notes.contains(text));
    }
}

#[test]
fn only_copies_outside_the_basket_reduce_risk() {
    let f = Fixture::new();
    f.asset("repograph.toml", &format!("{CONFIG}\n[scan]\ngitignore=false"));
    f.git(&["init", "-q"]);
    f.asset(".gitignore", "*.png\n");
    f.asset("lab/a.png", "shared");
    f.asset("lab/b.png", "shared");
    f.asset("lab/c.png", "unique");
    f.git(&["add", "-f", "lab/b.png", "lab/c.png"]);
    f.git(&["commit", "-qm", "track two assets"]);
    f.basket(&["lab/a.png", "lab/b.png", "lab/c.png"]);

    let plan = f.plan();
    let [ignored, tracked, singleton] = plan.items.as_slice() else {
        panic!("expected three candidates")
    };
    assert_eq!(ignored.git, Some(GitFileState::Ignored));
    assert_eq!(tracked.git, Some(GitFileState::Tracked));
    assert_eq!(singleton.risk, CleanupRisk::Safe);
    for (item, peer) in [(ignored, "lab/b.png"), (tracked, "lab/a.png")] {
        assert_eq!(item.risk, CleanupRisk::Review);
        assert_eq!(item.duplicates, [peer]);
        assert!(
            item.notes
                .iter()
                .any(|n| n.contains("其他 1 份也在清理籃中"))
        );
        assert!(!item.notes.iter().any(|n| n.contains("清理籃外另有")));
    }

    f.asset("lab/untouched.png", "shared");
    let plan = f.plan();
    for (item, peer) in plan.items.iter().zip(["lab/b.png", "lab/a.png"]) {
        assert_eq!(item.risk, CleanupRisk::Safe);
        assert_eq!(item.duplicates, [peer, "lab/untouched.png"]);
        assert!(
            item.notes
                .iter()
                .any(|n| n.contains("清理籃外另有 1 份相同內容"))
        );
        assert!(
            item.notes
                .iter()
                .any(|n| n.contains("其他 1 份也在清理籃中"))
        );
    }
}

#[test]
fn sidecar_that_leaves_with_a_basket_item_is_not_a_surviving_copy() {
    let f = Fixture::new();
    f.asset("lab/a.png", "same bytes");
    f.asset("lab/b.png", "different");
    f.asset("lab/b.png.import", "same bytes");
    f.basket(&["lab/a.png", "lab/b.png"]);
    let plan = f.plan();
    assert_eq!(plan.items[0].duplicates, ["lab/b.png.import"]);
    assert_eq!(plan.items[0].risk, CleanupRisk::Review);
    assert!(
        plan.items[0]
            .notes
            .iter()
            .any(|n| n.contains("其他 1 份也在清理籃中"))
    );
}
