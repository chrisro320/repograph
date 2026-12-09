use super::*;
use crate::config::Settings;
use std::{fs, path::Path, process::Command, time::Duration};

fn git(root: &Path, args: &[&str]) {
    let output = Command::new("git").arg("-C").arg(root).args(["-c","user.name=Fixture","-c","user.email=fixture@example.invalid","-c","commit.gpgsign=false"]).args(args).output().unwrap();
    assert!(output.status.success(),"{}",String::from_utf8_lossy(&output.stderr));
}
fn commit(root: &Path, title: &str) { git(root,&["add","-A"]); git(root,&["commit","-qm",title]); }
fn file(root: &Path, path: &str, text: &str) {
    let target = root.join(path); fs::create_dir_all(target.parent().unwrap()).unwrap(); fs::write(target,text).unwrap();
}
fn index(root: &Path) -> Index { Index::build(root.into(),Settings::inferred(root).unwrap()).unwrap() }
fn run(i: &Index) -> DriftReport { let r = report(i,None,&Default::default()).unwrap(); assert!(r.complete); r }
#[test]
fn rename_chain_directory_deletion_and_relative_rewrite() {
    let temp = tempfile::tempdir().unwrap(); let p = temp.path();
    git(p,&["init","-q"]);
    file(p,"before/item.rs","unique\n"); file(p,"lost.rs","deleted content\n");
    let text = "# Manual\n🪶 [local](../before/item.rs?q=1#key) [root](/before/item.rs)\n[folder](/before/)\n[deleted](/lost.rs)\n[here](#section) [url](https://unit.invalid/)\n";
    file(p,"notes/guide.md",text); commit(p,"initial");
    git(p,&["mv","before","middle"]); commit(p,"first rename");
    git(p,&["mv","middle","after"]); git(p,&["rm","lost.rs"]); commit(p,"second rename");
    let i = index(p); let r = run(&i); let d = &r.docs[0]; assert_eq!(d.title,"Manual"); assert_eq!(d.findings.len(),4);
    for (row,expected) in d.findings[..3].iter().zip(["../after/item.rs?q=1#key","/after/item.rs","/after/"]) {
        let DriftFinding::Renamed {replacement,commit,..} = row else { panic!("{row:?}") };
        assert_eq!(replacement,expected); assert_eq!(commit.as_ref().unwrap().subject,"first rename");
    }
    assert!(matches!(&d.findings[3],DriftFinding::Gone {commit:Some(c),..} if c.subject=="second rename"));
    assert_eq!(rewrite(&i,&d.path,d.sha256.as_deref().unwrap(),"before","after").unwrap(),text.replace("before/","after/"));
    file(p,"after/item.rs","subject changed\n"); assert_ne!(run(&index(p)).docs[0].basis,d.basis);
    file(p,"notes/guide.md",&format!("{text}\n")); assert_ne!(run(&index(p)).docs[0].basis,d.basis);
}

#[test]
fn incremental_writes_match_cold_references_modules_and_drift() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    git(root, &["init", "-q"]);
    file(root, ".gitignore", "hidden/\n*.skip\n");
    file(root, "hidden/yes.rs", "ignored");
    file(root, "old/file.rs", "LegacyIdentifier");
    file(root, "docs/guide.md", "[item](../old/file.rs)\n");
    file(root, "docs/names.md", "`LegacyIdentifier`\n");
    file(root, "docs/refs.md", "[exists](../hidden/yes.rs) [missing](../hidden/no.rs) [absent](../a/b.skip) [future](../future/x.rs)\n");
    commit(root, "documented");
    git(root, &["mv", "old", "new"]);
    commit(root, "moved");
    let mut previous = index(root);
    let mut cache = DriftCache::default();
    let mut compare = |p: &Index| {
        let cold = index(root);
        assert!(p.refs.iter().eq(cold.refs.iter()));
        assert_eq!(serde_json::to_value(p.partition.modules(None, true).unwrap()).unwrap(),
            serde_json::to_value(cold.partition.modules(None, true).unwrap()).unwrap());
        let report = cache.refresh(p, &AtomicBool::new(false)).unwrap();
        assert_eq!(serde_json::to_value(&*report).unwrap(), serde_json::to_value(run(&cold)).unwrap());
        report
    };
    let before = compare(&previous);
    let guide = before.docs.iter().find(|d| d.path == "docs/guide.md").unwrap();
    let text = rewrite(&previous, &guide.path, guide.sha256.as_deref().unwrap(), "old/file.rs", "new/file.rs").unwrap();
    for (path, text) in [("docs/guide.md", text.as_str()), ("docs/guide.md", "[item](../old/file.rs)\n"),
        ("future/x.rs", "new target"), ("new/file.rs", "replacement"), ("future/x.rs", "LegacyIdentifier")] {
        file(root, path, text);
        previous = Index::build_with_previous(root.into(), Settings::inferred(root).unwrap(), Some(&previous)).unwrap();
        compare(&previous);
    }
    let rows = previous.refs.outbound_file("docs/refs.md");
    assert!(rows.iter().any(|r| r.raw == "../hidden/yes.rs" && r.target_type == crate::api::TargetType::External));
    assert!(rows.iter().any(|r| r.raw == "../hidden/no.rs" && !r.broken && r.target_type == crate::api::TargetType::Missing));
    assert!(rows.iter().any(|r| r.raw == "../a/b.skip" && !r.broken && r.target_type == crate::api::TargetType::Missing));
    assert!(rows.iter().any(|r| r.target.as_deref() == Some("future/x.rs") && r.target_type == crate::api::TargetType::File));
    file(root, "hidden/no.rs", "now exists");
    previous = Index::build_with_previous(root.into(), Settings::inferred(root).unwrap(), Some(&previous)).unwrap();
    compare(&previous);
    assert!(previous.refs.outbound_file("docs/refs.md").iter().any(|r| r.raw == "../hidden/no.rs" && r.target_type == crate::api::TargetType::External));
    fs::remove_file(root.join("hidden/no.rs")).unwrap();
    file(root, ".gitignore", "hidden/\n");
    previous = Index::build_with_previous(root.into(), Settings::inferred(root).unwrap(), Some(&previous)).unwrap();
    compare(&previous);
    assert!(previous.refs.outbound_file("docs/refs.md").iter().any(|r| r.raw == "../a/b.skip" && r.broken));
}
#[test]
fn whole_word_removed_evidence_with_dirty_file_and_thresholds() {
    let temp = tempfile::tempdir().unwrap(); let p = temp.path(); git(p,&["init","-q"]);
    let doc = "# Manual\n`ns::DeletedWord` `x.PendingWord` `KeptWord` `tool/NotAName`\n[frequent](often.rs) [large](many.rs) [quiet](quiet.rs)\n```\n`FencedWord`\n```\n";
    file(p,"manual.md",doc); file(p,"often.rs","start\n"); file(p,"many.rs",""); file(p,"quiet.rs","start\n");
    file(p,"舊 file.rs","DeletedWord PendingWord KeptWord FencedWord\n"); file(p,"else.rs","KeptWord DeletedWordLonger\n"); commit(p,"documented");
    file(p,"舊 file.rs","PendingWord\n"); file(p,"often.rs","1\n"); file(p,"many.rs",&"addition\n".repeat(80)); file(p,"quiet.rs",&"minor\n".repeat(77)); commit(p,"removed declaration");
    file(p,"often.rs","2\n"); commit(p,"twice"); file(p,"often.rs","3\n"); commit(p,"third"); file(p,"舊 file.rs","replacement\n");
    let r = run(&index(p)); let d = &r.docs[0]; assert_eq!(d.findings.len(),4,"{:?}",d.findings);
    assert!(matches!(&d.findings[0], DriftFinding::RemovedName {line:2,name,evidence} if name=="DeletedWord" && evidence.path=="舊 file.rs" && evidence.commit.as_ref().unwrap().subject=="removed declaration" && evidence.text.contains(name)));
    assert!(matches!(&d.findings[1], DriftFinding::RemovedName {line:2,name,evidence} if name=="PendingWord" && evidence.commit.is_none()));
    assert!(d.findings.iter().any(|f| matches!(f,DriftFinding::ChangedAfter {target,commits:3,last,..} if target=="often.rs" && last.subject=="third")));
    assert!(d.findings.iter().any(|f| matches!(f,DriftFinding::ChangedAfter {target,lines:80,..} if target=="many.rs")));
    file(p,"manual.md",&format!("{doc}\n")); assert!(run(&index(p)).docs.is_empty());
}
#[test]
fn no_history_and_bounded_history_never_invent_evidence() {
    let temp = tempfile::tempdir().unwrap(); let p = temp.path();
    file(p,".gitignore","ignored/\n"); file(p,"ignored/exists.rs","present\n");
    file(p,"first.md","[lost](lost.rs) [same](#here) [away](https://unit.invalid/missing) [ignored](ignored/missing.rs) [external](ignored/exists.rs) `MissingWord`\n");
    let r = run(&index(p)); assert!(!r.git); assert_eq!(r.docs[0].findings.len(),1);
    assert!(matches!(&r.docs[0].findings[0],DriftFinding::Gone {old_path,commit:None,..} if old_path=="lost.rs"));
    git(p,&["init","-q"]); commit(p,"initial"); let i = index(p);
    for limits in [Limits {bytes:1,..Default::default()},Limits {timeout:Duration::ZERO,..Default::default()}] {
        let r = compute(&i,None,&Default::default(),limits).unwrap(); assert!(r.git && !r.complete); assert!(r.docs[0].since.is_none());
    }
}

#[test]
fn published_declaration_prevents_a_removed_name_alert() {
    use crate::refs::extracted::{Contribution,Origin};
    let temp = tempfile::tempdir().unwrap(); let p = temp.path(); git(p,&["init","-q"]);
    file(p,"manual.md","`ExportedWord`\n"); file(p,"data.rs","ExportedWord\n"); commit(p,"initial");
    file(p,"data.rs","replacement\n"); let i = index(p); assert_eq!(run(&i).docs.len(),1);
    let row = serde_json::from_value(serde_json::json!({"facets":{},"symbols":["ExportedWord"]})).unwrap();
    let plugin = Arc::new(Contribution {origin:Arc::new(Origin {plugin_id:"fixture".into(),revision:"1".into()}),files:[("data.rs".into(),row)].into()});
    let published = i.with_contributions([("fixture".into(),plugin)].into());
    assert!(run(&published).docs.is_empty());
}

#[test]
fn an_extinct_directory_move_cannot_expand_its_own_prefix() {
    let temp = tempfile::tempdir().unwrap(); let p = temp.path(); git(p,&["init","-q"]);
    file(p,"notes.md","[missing](before/never.rs)\n"); file(p,"before/known.rs","unique\n"); commit(p,"documented");
    fs::create_dir_all(p.join("before/nested")).unwrap(); git(p,&["mv","before/known.rs","before/nested/known.rs"]); commit(p,"nested");
    git(p,&["rm","before/nested/known.rs"]); commit(p,"removed");
    let r = run(&index(p));
    assert!(matches!(&r.docs[0].findings[0],DriftFinding::Gone {old_path,commit:None,..} if old_path=="before/never.rs"));
}

#[test]
fn renames_distinguish_recreated_intermediate_paths() {
    let tmp = tempfile::tempdir().unwrap();
    let p = tmp.path();
    git(p,&["init","-q"]);
    file(p,"guide.md","[original](a.rs)\n[reused](b.rs)\n");
    file(p,"a.rs","first incarnation\n");
    commit(p,"original");
    git(p,&["mv","a.rs","b.rs"]); commit(p,"first move");
    git(p,&["mv","b.rs","c.rs"]); commit(p,"second move");
    file(p,"b.rs","unrelated incarnation\n"); commit(p,"reuse path");
    git(p,&["mv","b.rs","d.rs"]); commit(p,"unrelated move");
    let r = run(&index(p));
    let renamed: Vec<_> = r.docs[0].findings.iter().filter_map(|f| match f {
        DriftFinding::Renamed { old_path, new_path, .. } => Some((old_path.as_str(), new_path.as_str())),
        _ => None,
    }).collect();
    assert_eq!(renamed,[("a.rs","c.rs"),("b.rs","d.rs")]);
    file(p,"b.rs","third incarnation");
    let r = run(&index(p));
    assert!(matches!(&r.docs[0].findings[0], DriftFinding::Renamed {old_path,new_path,..} if old_path=="a.rs" && new_path=="c.rs"));
    assert!(matches!(&r.docs[0].findings[1], DriftFinding::ChangedAfter {target,..} if target=="b.rs"));
}

#[test]
fn deleted_public_declarations_keep_evidence_without_exposing_private_or_excluded_files() {
    let tmp = tempfile::tempdir().unwrap();
    let p = tmp.path();
    git(p,&["init","-q"]);
    file(p,"guide.md","`LastDeclaration` `DocOnlyWord` `ExcludedWord` `ProtectedWord`");
    file(p,"removed.rs","LastDeclaration\n");
    file(p,"old.md","DocOnlyWord\n");
    file(p,"ignored/old.rs","ExcludedWord\n");
    file(p,"old.key","-----BEGIN PRIVATE KEY-----\nProtectedWord\n");
    commit(p,"documented");
    git(p,&["rm","-r","removed.rs","old.md","ignored","old.key"]);
    let build = || {
        let mut settings = Settings::inferred(p).unwrap();
        settings.config.scan.exclude.push("ignored".into());
        Index::build(p.into(),settings).unwrap()
    };
    let r = run(&build());
    assert!(matches!(&r.docs[0].findings[..],[DriftFinding::RemovedName {name,evidence,..}] if name=="LastDeclaration" && evidence.path=="removed.rs" && evidence.commit.is_none()));
    commit(p,"remove declarations");
    let r = run(&build());
    assert!(matches!(&r.docs[0].findings[..],[DriftFinding::RemovedName {name,evidence,..}] if name=="LastDeclaration" && evidence.text=="LastDeclaration" && evidence.commit.as_ref().unwrap().subject=="remove declarations"));
    let mut cache = DriftCache::default();
    assert_eq!(cache.refresh(&build(), &false.into()).unwrap().docs.len(), 1);
    file(p, ".git/info/exclude", "removed.rs\n");
    assert!(cache.refresh(&build(), &false.into()).unwrap().docs.is_empty());
    file(p, ".git/info/exclude", "");
    assert_eq!(cache.refresh(&build(), &false.into()).unwrap().docs.len(), 1);
}

#[test]
fn name_scan_handles_long_lines_chunk_boundaries_and_incomplete_searches() {
    use std::io::{Read, Write};
    let tmp = tempfile::tempdir().unwrap();
    let p = tmp.path();
    git(p,&["init","-q"]);
    file(p,"guide.md","`CrossChunk` `FullyGone`");
    file(p,"before.rs","CrossChunk FullyGone\n");
    commit(p,"documented");
    file(p,"before.rs","replacement");
    let mut text = vec![b' ';8190];
    text.extend_from_slice(b"CrossChunk ");
    text.resize(16383,b' ');
    text.extend_from_slice("界FullyGoneExtended".as_bytes());
    fs::write(p.join("long.dat"),&text).unwrap();
    assert!(matches!(&run(&index(p)).docs[0].findings[..], [DriftFinding::RemovedName {name,..}] if name=="FullyGone"));
    let mut long = fs::File::create(p.join("long.dat")).unwrap();
    std::io::copy(&mut std::io::repeat(b'x').take(word_scan::LIMIT as u64),&mut long).unwrap();
    long.write_all(b" FullyGone ").unwrap();
    let r = report(&index(p),None,&Default::default()).unwrap();
    assert!(!r.complete && r.docs.is_empty());
}

#[test]
fn interrupted_name_scan_stops_before_reading_another_chunk() {
    struct Slow<'a>(&'a AtomicBool);
    impl std::io::Read for Slow<'_> {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            assert!(!self.0.swap(true,Ordering::Relaxed));
            buf.fill(b'x');
            Ok(buf.len())
        }
    }
    let cancel = AtomicBool::new(false);
    let mut missing = HashSet::from(["AbsentName".into()]);
    assert!(word_scan::scan(Slow(&cancel),&mut missing,10,word_scan::LIMIT,&cancel).is_err());
}
