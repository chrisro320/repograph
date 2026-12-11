use serde_json::Value;
use std::{fs, process::Command};
#[test]
fn doc_filter_reports_only_the_requested_document_with_evidence() {
    let tmp = tempfile::tempdir().unwrap(); let root = tmp.path();
    fs::write(root.join("one.md"),"[missing](first.rs)\n").unwrap();
    fs::write(root.join("two.md"),"# Second\n[lost](second.rs)\n").unwrap();
    let run = |opts: &[&str]| {
        let output = Command::new(env!("CARGO_BIN_EXE_repograph")).env("REPOGRAPH_LANG", "zh-TW").env_remove("LC_ALL").env_remove("LC_MESSAGES").env_remove("LANG").current_dir(root).args(["drift","--repo",".","--doc","two.md"]).args(opts).output().unwrap();
        assert!(output.status.success(),"{}",String::from_utf8_lossy(&output.stderr)); String::from_utf8(output.stdout).unwrap()
    };
    let r: Value = serde_json::from_str(&run(&["--json"])).unwrap();
    assert_eq!(r["docs"].as_array().unwrap().len(),1); assert_eq!(r["docs"][0]["title"],"Second");
    assert_eq!(r["docs"][0]["findings"][0]["old_path"],"second.rs");
    assert!(run(&[]).contains("第 2 行 · 路徑不存在：second.rs"));
}
