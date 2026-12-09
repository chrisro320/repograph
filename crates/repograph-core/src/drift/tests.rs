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
