use super::*;
use crate::{api::{AssetMeta, TargetType}, scan::root};

const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x01\x40\x00\x00\x00\xa0\x08\x06\x00\x00\x00";
const MAPPED: &str = "[[references.roots]]\nprefix='res://'\nbase={nearest_ancestor_with='marker'}\n";

fn put(dir: &Path, path: &str, bytes: impl AsRef<[u8]>) {
    let file = dir.join(path);
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(file, bytes).unwrap();
}

fn index(dir: &Path) -> Index {
    let dir = root(dir).unwrap();
    Index::build(dir.clone(), Settings::load(&dir, None).unwrap()).unwrap()
}

fn store(i: &Index) -> CatalogStore { CatalogStore::new(&i.repo.root, &i.repo.settings.config.scan, None).unwrap() }
fn apply(i: &Index, request: &Repair) -> Result<RepairResult> {
    request.apply(i, Settings::load(&i.repo.root, None)?, &store(i), tempfile::tempdir()?.path(), false, |_| Ok(()))
}
fn broken(i: &Index, path: &str, n: usize, target: &str) -> Repair {
    let r = &i.refs.outbound_file(path)[n];
    assert!(r.broken, "{r:?}");
    Repair::Broken { path: path.into(), line: r.line, col: r.col, raw: r.raw.clone(), new_path: target.into() }
}
fn format() -> Repair { Repair::Format { path: "art/pic.jpg".into(), detected: "png".into() } }
fn apply_all(i: &Index, requests: &[Repair]) -> Result<RepairBatch> {
    Repair::apply_all(requests, i, Settings::load(&i.repo.root, None)?, &store(i), tempfile::tempdir()?.path(), false, |_| Ok(()))
}
fn png(path: &str) -> Repair { Repair::Format { path: path.into(), detected: "png".into() } }

#[test]
fn many_formats_move_in_one_transaction_and_skip_only_what_cannot_move() {
    let temp = tempfile::tempdir().unwrap();
    let p = temp.path();
    for (n, name) in ["a", "b", "c", "d"].iter().enumerate() { put(p, &format!("art/{name}.jpg"), [PNG, &[n as u8]].concat()); }
    put(p, "art/c.png", "occupied");
    let md = "![a](art/a.jpg) ![b](art/b.jpg) ![c](art/c.jpg)\n[d](art/d.jpg)\n";
    put(p, "readme.md", md);
    put(p, "css/main.css", "a{background:url('../art/b.jpg')}");
    let i = index(p);
    assert!(apply_all(&i, &[png("art/c.jpg")]).is_err());
    let link = Repair::Broken { path: "readme.md".into(), line: 1, col: 1, raw: "x".into(), new_path: "readme.md".into() };
    assert!(apply_all(&i, &[png("art/a.jpg"), link]).is_err());
    assert!(apply_all(&i, &[]).is_err());
    let done = apply_all(&i, &[png("art/a.jpg"), png("art/b.jpg"), png("art/c.jpg"), png("art/d.jpg"), png("art/a.jpg")]).unwrap();
    assert_eq!(done.repaired, 3);
    assert_eq!(done.skipped.iter().map(|s| s.path.as_str()).collect::<Vec<_>>(), ["art/c.jpg", "art/a.jpg"]);
    assert!(done.skipped.iter().all(|s| !s.reason.is_empty()));
    assert_eq!(done.change.files, 8);
    assert_eq!(fs::read_to_string(p.join("readme.md")).unwrap(), md.replace("a.jpg", "a.png").replace("b.jpg", "b.png").replace("d.jpg", "d.png"));
    assert_eq!(fs::read_to_string(p.join("css/main.css")).unwrap(), "a{background:url('../art/b.png')}");
    for name in ["a", "b", "d"] { assert!(p.join(format!("art/{name}.png")).exists() && !p.join(format!("art/{name}.jpg")).exists()); }
    assert_eq!(fs::read_to_string(p.join("art/c.png")).unwrap(), "occupied");
    TxEngine::new(&i.repo.root, false).undo(&done.change.batch_id).unwrap();
    assert_eq!(fs::read_to_string(p.join("readme.md")).unwrap(), md);
    for (n, name) in ["a", "b", "c", "d"].iter().enumerate() { assert_eq!(fs::read(p.join(format!("art/{name}.jpg"))).unwrap(), [PNG, &[n as u8]].concat()); }
    for name in ["a", "b", "d"] { assert!(!p.join(format!("art/{name}.png")).exists()); }
}

#[test]
fn batch_skips_shadowing_moves_and_reports_the_first_requested_failure() {
    let temp = tempfile::tempdir().unwrap();
    let p = temp.path();
    put(p, "repograph.toml", "[[references.roots]]\nprefix='/'\nbase={nearest_ancestor_with='marker'}\ntry=['art','.']");
    put(p, "marker", "");
    put(p, "art/pic.jpg", PNG);
    put(p, "art/other.jpg", [PNG, b"x"].concat());
    put(p, "art/busy.jpg", [PNG, b"y"].concat());
    put(p, "art/busy.png", "occupied");
    put(p, "pic.png", "another file");
    put(p, "readme.md", "![main](/pic.png) ![other](/art/other.jpg)");
    let i = index(p);
    let first = apply_all(&i, &[png("art/busy.jpg"), png("art/missing.jpg")]).err().unwrap();
    assert_eq!(first.to_string(), crate::tr!("units.destination_exists", name = "art/busy.png"));
    let done = apply_all(&i, &[png("art/pic.jpg"), png("art/other.jpg")]).unwrap();
    assert_eq!((done.repaired, done.skipped.len(), done.skipped[0].path.as_str()), (1, 1, "art/pic.jpg"));
    assert_eq!(fs::read(p.join("art/pic.jpg")).unwrap(), PNG);
    assert!(p.join("art/other.png").exists() && !p.join("art/pic.png").exists());
    assert_eq!(fs::read_to_string(p.join("readme.md")).unwrap(), "![main](/pic.png) ![other](/art/other.png)");
}

#[test]
fn one_unsafe_link_edit_does_not_discard_the_rest_of_its_source() {
    let temp = tempfile::tempdir().unwrap();
    let p = temp.path();
    put(p, "guide.md", "[one](old/a.md) and `./b.md`\n");
    put(p, "new/a.md", "");
    put(p, "new/b c.md", "");
    let i = index(p);
    let requests = [broken(&i, "guide.md", 0, "new/a.md"), broken(&i, "guide.md", 1, "new/b c.md")];
    let done = apply_all(&i, &requests).unwrap();
    assert_eq!((done.repaired, done.skipped.len()), (1, 1));
    assert_eq!(fs::read_to_string(p.join("guide.md")).unwrap(), "[one](new/a.md) and `./b.md`\n");
}

#[test]
fn unlink_keeps_the_text_and_every_other_reference_across_undo() {
    let temp = tempfile::tempdir().unwrap();
    let p = temp.path();
    put(p, "art/pic.png", PNG);
    put(p, "new.md", "");
    let text = "See [![pic](art/pic.png)](gone.md) and [plan](<old plan.md> \"t\") or [x](moved.md).\n![img](missing.png) [ref][r]\n\n[r]: missing-def.md\n";
    put(p, "guide.md", text);
    let i = index(p);
    let outbound = i.refs.outbound_file("guide.md");
    let at = |raw: &str| outbound.iter().find(|r| r.raw == raw).unwrap_or_else(|| panic!("{raw}: {outbound:?}"));
    let unlink = |raw: &str| { let r = at(raw); Repair::Unlink { path: "guide.md".into(), line: r.line, col: r.col, raw: r.raw.clone() } };
    let relink = { let r = at("moved.md"); Repair::Broken { path: "guide.md".into(), line: r.line, col: r.col, raw: r.raw.clone(), new_path: "new.md".into() } };
    let done = apply_all(&i, &[unlink("gone.md"), unlink("old plan.md"), relink, unlink("missing.png"), unlink("missing-def.md")]).unwrap();
    assert_eq!((done.repaired, done.skipped.len(), done.change.files), (3, 2, 1));
    let fixed = "See ![pic](art/pic.png) and plan or [x](new.md).\n![img](missing.png) [ref][r]\n\n[r]: missing-def.md\n";
    assert_eq!(fs::read_to_string(p.join("guide.md")).unwrap(), fixed);
    let next = index(p);
    assert!(next.refs.outbound_file("guide.md").iter().any(|r| r.raw == "art/pic.png" && !r.broken && r.col == "See ![pic](".len() + 1));
    TxEngine::new(&i.repo.root, false).undo(&done.change.batch_id).unwrap();
    assert_eq!(fs::read_to_string(p.join("guide.md")).unwrap(), text);
}

#[test]
fn identical_catalogued_copies_are_not_moved_together() {
    let temp = tempfile::tempdir().unwrap();
    let p = temp.path();
    put(p, "art/a.jpg", PNG);
    put(p, "art/b.jpg", PNG);
    let i = index(p);
    let catalog = store(&i);
    catalog.update(None, |c| {
        c.assets.insert("art/a.jpg".into(), AssetMeta { review_note: "keep".into(), ..Default::default() });
        Ok(())
    }).unwrap();
    catalog.reconcile(&i, None).unwrap();
    let done = apply_all(&i, &[png("art/a.jpg"), png("art/b.jpg")]).unwrap();
    assert_eq!((done.repaired, done.skipped.len()), (1, 1));
    assert_eq!(done.skipped[0].path, "art/b.jpg");
    let next = index(p);
    catalog.reconcile(&next, Some(&i.repo)).unwrap();
    assert_eq!(catalog.read().unwrap().1.assets["art/a.png"].review_note, "keep");
}

#[test]
fn many_links_rewrite_each_source_once_and_undo_together() {
    let temp = tempfile::tempdir().unwrap();
    let p = temp.path();
    let guide = "[one](old/a.md) [two](old/b.md#part) [bad](gone.md)\n";
    put(p, "docs/guide.md", guide);
    put(p, "notes.md", "[a](old/a.md)");
    put(p, "new/a.md", "");
    put(p, "new/b.md", "");
    let i = index(p);
    let requests = [broken(&i, "docs/guide.md", 0, "new/a.md"), broken(&i, "docs/guide.md", 1, "new/b.md"),
        broken(&i, "docs/guide.md", 2, "missing.md"), broken(&i, "notes.md", 0, "new/a.md"), broken(&i, "notes.md", 0, "new/b.md")];
    let done = apply_all(&i, &requests).unwrap();
    assert_eq!(done.repaired, 3);
    assert_eq!(done.skipped.iter().map(|s| s.path.as_str()).collect::<Vec<_>>(), ["docs/guide.md", "notes.md"]);
    assert_eq!(done.change.files, 2);
    assert_eq!(fs::read_to_string(p.join("docs/guide.md")).unwrap(), "[one](../new/a.md) [two](../new/b.md#part) [bad](gone.md)\n");
    assert_eq!(fs::read_to_string(p.join("notes.md")).unwrap(), "[a](new/a.md)");
    TxEngine::new(&i.repo.root, false).undo(&done.change.batch_id).unwrap();
    assert_eq!(fs::read_to_string(p.join("docs/guide.md")).unwrap(), guide);
    assert_eq!(fs::read_to_string(p.join("notes.md")).unwrap(), "[a](old/a.md)");
}

#[test]
fn exact_utf16_occurrence_and_undo() {
    let temp = tempfile::tempdir().unwrap();
    let p = temp.path();
    let text = "# Title\r\n𐐷 [one](old.md?q=x#here) [two](old.md?q=x#here)\r\n";
    put(p, "docs/guide.md", text);
    put(p, "art/名 #1 (copy).md", "ok");
    let i = index(p);
    let request = broken(&i, "docs/guide.md", 1, "art/名 #1 (copy).md");
    let result = apply(&i, &request).unwrap();
    assert_eq!(result.files, 1);
    assert_eq!(fs::read_to_string(p.join("docs/guide.md")).unwrap(), text.replace("[two](old.md", "[two](../art/名%20%231%20%28copy%29.md"));
    assert!(apply(&i, &request).is_err());
    let tx = TxEngine::new(&i.repo.root, false);
    assert_eq!(tx.last_change("docs/guide.md").unwrap().unwrap().label, result.label);
    tx.undo(&result.batch_id).unwrap();
    assert_eq!(fs::read_to_string(p.join("docs/guide.md")).unwrap(), text);
}

#[test]
fn mapped_link_must_reach_the_selected_directory() {
    let temp = tempfile::tempdir().unwrap();
    let p = temp.path();
    put(p, "repograph.toml", MAPPED);
    put(p, "app/marker", "");
    put(p, "app/art/new/pic.jpg", "");
    put(p, "app/docs/readme.md", "[dir](res://old/?lang=en#part)");
    put(p, "outside/file.md", "");
    let i = index(p);
    let path = "app/docs/readme.md";
    assert!(apply(&i, &broken(&i, path, 0, "outside")).is_err());
    apply(&i, &broken(&i, path, 0, "app/art/new")).unwrap();
    assert_eq!(fs::read_to_string(p.join(path)).unwrap(), "[dir](res://art/new/?lang=en#part)");
    let next = index(p);
    let r = &next.refs.outbound_file(path)[0];
    assert_eq!(r.target_type, TargetType::Dir);
    assert_eq!(r.target.as_deref(), Some("app/art/new"));
}

#[test]
fn stale_links_unsafe_targets_and_read_only_are_rejected() {
    let temp = tempfile::tempdir().unwrap();
    let p = temp.path();
    put(p, "guide.md", "[old](gone.md)");
    put(p, "ok.md", "");
    let i = index(p);
    for target in ["../ok.md", "/ok.md", "./ok.md", ".git/config", ".repograph/catalog.json", "missing.md", ""] {
        assert!(apply(&i, &broken(&i, "guide.md", 0, target)).is_err());
    }
    let request = broken(&i, "guide.md", 0, "ok.md");
    assert!(request.apply(&i, Settings::load(p, None).unwrap(), &store(&i), tempfile::tempdir().unwrap().path(), true, |_| Ok(())).is_err());
    put(p, "gone.md", "now present");
    assert!(apply(&i, &request).is_err());
    fs::remove_file(p.join("gone.md")).unwrap();
    put(p, "guide.md", "[old](gone.md) edited");
    assert!(apply(&i, &request).is_err());
    assert_eq!(fs::read_to_string(p.join("guide.md")).unwrap(), "[old](gone.md) edited");
    assert!(!p.join(".repograph/tx").exists());
}

#[test]
fn format_preserves_content_links_and_catalog_across_undo() {
    let temp = tempfile::tempdir().unwrap();
    let p = temp.path();
    put(p, "repograph.toml", MAPPED);
    put(p, "marker", "");
    put(p, "art/pic.jpg", PNG);
    let md = "![a](art/pic.jpg?q=1#img) [b](/art/pic.jpg)\n`res://art/pic.jpg`\n";
    let css = "body{background:url('../art/pic.jpg#alt')}";
    put(p, "readme.md", md);
    put(p, "css/main.css", css);
    let i = index(p);
    let catalog = store(&i);
    catalog.update(None, |c| {
        c.assets.insert("art/pic.jpg".into(), AssetMeta { review_note: "retain".into(), ..Default::default() });
        Ok(())
    }).unwrap();
    catalog.reconcile(&i, None).unwrap();
    let result = apply(&i, &format()).unwrap();
    assert_eq!(result.files, 4);
    assert_eq!(fs::read(p.join("art/pic.png")).unwrap(), PNG);
    assert!(!p.join("art/pic.jpg").exists());
    assert_eq!(fs::read_to_string(p.join("readme.md")).unwrap(), md.replace("jpg", "png"));
    assert_eq!(fs::read_to_string(p.join("css/main.css")).unwrap(), css.replace("jpg", "png"));
    let next = index(p);
    assert_eq!(next.refs.exact("art/pic.png").count(), 4);
    assert_eq!(catalog.reconcile(&next, Some(&i.repo)).unwrap(), 1);
    assert_eq!(catalog.read().unwrap().1.assets["art/pic.png"].review_note, "retain");
    TxEngine::new(&i.repo.root, false).undo(&result.batch_id).unwrap();
    assert!(!p.join("art/pic.png").exists());
    assert_eq!(fs::read(p.join("art/pic.jpg")).unwrap(), PNG);
    assert_eq!(fs::read_to_string(p.join("readme.md")).unwrap(), md);
    assert_eq!(fs::read_to_string(p.join("css/main.css")).unwrap(), css);
    assert_eq!(catalog.reconcile(&index(p), Some(&next.repo)).unwrap(), 1);
    assert_eq!(catalog.read().unwrap().1.assets["art/pic.jpg"].review_note, "retain");
}

#[test]
fn refuses_collision_forged_format_and_stale_inbound_refs() {
    let temp = tempfile::tempdir().unwrap();
    let p = temp.path();
    put(p, "art/pic.jpg", PNG);
    put(p, "guide.md", "![a](art/pic.jpg)");
    let i = index(p);
    for detected in ["webp", "jpg", "../pic.png"] {
        assert!(apply(&i, &Repair::Format { path: "art/pic.jpg".into(), detected: detected.into() }).is_err());
    }
    put(p, "art/pic.png", "occupied");
    assert!(apply(&i, &format()).is_err());
    assert_eq!(fs::read_to_string(p.join("art/pic.png")).unwrap(), "occupied");
    fs::remove_file(p.join("art/pic.png")).unwrap();
    put(p, "added.md", "![b](art/pic.jpg)");
    assert!(apply(&i, &format()).is_err());
    fs::remove_file(p.join("added.md")).unwrap();
    put(p, "guide.md", "![a](art/pic.jpg) changed");
    assert!(apply(&i, &format()).is_err());
    let i = index(p);
    put(p, "art/pic.jpg", [PNG, b"change"].concat());
    assert!(apply(&i, &format()).is_err());
    assert!(!p.join("art/pic.png").exists());
}

#[test]
fn refuses_unmanaged_references_and_companions_without_partial_moves() {
    for (config, path) in [("[scan]\nnoise_dirs=['hidden']", "hidden/guide.md"),
        ("[cleanup]\nsidecars=['{path}.info']", "art/pic.jpg.info"),
        ("[cleanup]\nsidecars=['{path}.info']", "art/pic.png.info")] {
        let temp = tempfile::tempdir().unwrap();
        let p = temp.path();
        put(p, "repograph.toml", config);
        put(p, "art/pic.jpg", PNG);
        put(p, "readme.md", "![a](art/pic.jpg)");
        put(p, path, "![b](../art/pic.jpg)");
        assert!(apply(&index(p), &format()).is_err());
        assert_eq!(fs::read_to_string(p.join(path)).unwrap(), "![b](../art/pic.jpg)");
        assert_eq!(fs::read_to_string(p.join("readme.md")).unwrap(), "![a](art/pic.jpg)");
        assert_eq!(fs::read(p.join("art/pic.jpg")).unwrap(), PNG);
        assert!(!p.join("art/pic.png").exists());
    }
}

#[test]
fn format_probes_uppercase_extensions_without_truncating_the_file() {
    let temp = tempfile::tempdir().unwrap();
    let p = temp.path();
    let bytes = [PNG, &[0x56; 8192]].concat();
    put(p, "asset.JPEG", &bytes);
    put(p, "style.css", "a{background:url(asset.JPEG),url(asset.JPEG?rev=1)}");
    let i = index(p);
    let request = Repair::Format { path: "asset.JPEG".into(), detected: "png".into() };
    apply(&i, &request).unwrap();
    assert_eq!(fs::read(p.join("asset.png")).unwrap(), bytes);
    assert_eq!(fs::read_to_string(p.join("style.css")).unwrap(), "a{background:url(asset.png),url(asset.png?rev=1)}");
}

#[test]
fn format_cannot_shadow_an_unrelated_resolved_link() {
    let temp = tempfile::tempdir().unwrap();
    let p = temp.path();
    put(p, "repograph.toml", "[[references.roots]]\nprefix='/'\nbase={nearest_ancestor_with='marker'}\ntry=['art','.']");
    put(p, "marker", "");
    put(p, "art/pic.jpg", PNG);
    put(p, "pic.png", "another file");
    put(p, "readme.md", "![main](/pic.png)");
    let i = index(p);
    assert_eq!(i.refs.exact("pic.png").count(), 1);
    assert!(apply(&i, &format()).is_err());
    assert_eq!(fs::read(p.join("art/pic.jpg")).unwrap(), PNG);
    assert!(!p.join("art/pic.png").exists());
}

#[test]
fn stale_extractor_or_occupied_catalog_aborts_before_writes() {
    let temp = tempfile::tempdir().unwrap();
    let p = temp.path();
    put(p, "art/pic.jpg", PNG);
    let i = index(p);
    put(p, "extra.scene", "asset");
    let result = format().apply(&i, Settings::load(p, None).unwrap(), &store(&i), tempfile::tempdir().unwrap().path(), false, |repo| {
        assert!(repo.file("extra.scene").is_some());
        Err(conflict(crate::tr!("repair.pending")))
    });
    assert!(result.is_err());
    store(&i).update(None, |c| {
        c.assets.insert("art/pic.png".into(), AssetMeta::default());
        Ok(())
    }).unwrap();
    assert!(apply(&i, &format()).is_err());
    assert_eq!(fs::read(p.join("art/pic.jpg")).unwrap(), PNG);
    assert!(!p.join("art/pic.png").exists());
}

#[test]
fn quoted_mapped_paths_and_relative_imports_keep_their_syntax() {
    let temp = tempfile::tempdir().unwrap();
    let p = temp.path();
    put(p, "repograph.toml", format!("{MAPPED}\n[[references.patterns]]\nid='resource'\nlabel='Resource'\nextensions=['scene']\nregex='\"(res://[^\"]+)\"'"));
    put(p, "app/marker", "");
    put(p, "app/art/new name.png", PNG);
    put(p, "app/doc.scene", "asset=\"res://gone.png\"");
    put(p, "app/src/index.ts", "import '../gone.js';");
    put(p, "app/src/found.js", "");
    let i = index(p);
    apply(&i, &broken(&i, "app/doc.scene", 0, "app/art/new name.png")).unwrap();
    assert_eq!(fs::read_to_string(p.join("app/doc.scene")).unwrap(), "asset=\"res://art/new name.png\"");
    let i = index(p);
    apply(&i, &broken(&i, "app/src/index.ts", 0, "app/src/found.js")).unwrap();
    assert_eq!(fs::read_to_string(p.join("app/src/index.ts")).unwrap(), "import './found.js';");
}

#[cfg(unix)]
#[test]
fn protected_sources_and_aliases_are_not_replaced() {
    use std::os::unix::fs::{PermissionsExt, symlink};
    let temp = tempfile::tempdir().unwrap();
    let p = temp.path();
    put(p, "art/pic.jpg", PNG);
    put(p, "guide.md", "[a](absent.md) [pic](art/pic.jpg)");
    symlink("guide.md", p.join("alias.md")).unwrap();
    let i = index(p);
    assert!(apply(&i, &broken(&i, "alias.md", 0, "guide.md")).is_err());
    fs::remove_file(p.join("alias.md")).unwrap();
    fs::set_permissions(p.join("guide.md"), fs::Permissions::from_mode(0o444)).unwrap();
    let i = index(p);
    assert!(apply(&i, &format()).is_err());
    assert!(apply(&i, &broken(&i, "guide.md", 0, "art/pic.jpg")).is_err());
    assert_eq!(fs::read_to_string(p.join("guide.md")).unwrap(), "[a](absent.md) [pic](art/pic.jpg)");
    assert!(p.join("art/pic.jpg").exists());
}
