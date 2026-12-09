mod common;
use common::send;
use serde_json::{Value, json};
use std::{fs, net::SocketAddr, path::Path, time::Duration};
async fn api(addr: SocketAddr, verb: &str, path: &str, input: Value, expected: u16) -> Value {
    let r = send(addr,verb,path,"",&input.to_string()).await;
    assert_eq!(r.status,expected,"{path}: {}",String::from_utf8_lossy(&r.body)); r.json()
}
async fn ready(addr: SocketAddr, query: &str) -> Value {
    tokio::time::timeout(Duration::from_secs(8),async {
        loop { let r = api(addr,"GET",query,Value::Null,200).await; if r["state"] == "ready" {return r;} tokio::time::sleep(Duration::from_millis(20)).await; }
    }).await.unwrap()
}
async fn serve(root: &Path, cat: &Path, ro: bool) -> (SocketAddr,tokio::task::JoinHandle<std::io::Result<()>>) {
    let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap(); let addr = socket.local_addr().unwrap();
    let router = repograph_server::router(root.into(),None,Some(cat),addr.port(),ro,None).unwrap();
    (addr,tokio::spawn(repograph_server::listen(socket,router)))
}
#[tokio::test]
async fn report_dismiss_undo_and_hash_guarded_rewrite() {
    let tmp = tempfile::tempdir().unwrap(); let cat = tempfile::tempdir().unwrap(); let catalog = cat.path().join("catalog.json");
    let root = tmp.path(); let doc = root.join("manual.md"); let text = "# Manual\n[one](old.rs#anchor) [two](/old.rs)\n";
    fs::write(&doc,text).unwrap(); fs::write(root.join("new.rs"),"exists\n").unwrap(); fs::write(root.join("second.md"),"[missing](gone.rs)\n").unwrap();
    let (addr,server) = serve(root,&catalog,false).await;
    let report = ready(addr,"/api/drift?path=manual.md").await; assert_eq!(report["docs"].as_array().unwrap().len(),1);
    let d = &report["docs"][0]; let input = json!({"path":"manual.md","basis":d["basis"],"dismissed":true});
    assert_eq!(api(addr,"POST","/api/drift/dismiss",input.clone(),200).await["item"]["path"],"manual.md");
    let hidden = ready(addr,"/api/drift").await; assert_eq!(hidden["dismissed"],1); assert_eq!(hidden["docs"][0]["path"],"second.md");
    api(addr,"POST","/api/undo",json!({}),200).await; assert_eq!(ready(addr,"/api/drift").await["dismissed"],0);
    let request = json!({"path":"manual.md","sha256":d["sha256"],"old_path":"old.rs","new_path":"new.rs"});
    let mut stale = request.clone(); stale["sha256"] = json!("0".repeat(64)); api(addr,"POST","/api/drift/rewrite",stale,409).await; assert_eq!(fs::read_to_string(&doc).unwrap(),text);
    let applied = api(addr,"POST","/api/drift/rewrite",request.clone(),200).await;
    assert_eq!(applied["label"],"更新文件中的路徑"); assert_eq!(fs::read_to_string(&doc).unwrap(),text.replace("old.rs","new.rs"));
    api(addr,"POST",&format!("/api/tx/{}/undo",applied["batch_id"].as_str().unwrap()),json!({}),200).await; assert_eq!(fs::read_to_string(&doc).unwrap(),text);
    fs::write(&doc,"changed now").unwrap(); api(addr,"POST","/api/drift/rewrite",request.clone(),409).await;
    server.abort(); let (addr,server) = serve(root,&catalog,true).await;
    api(addr,"POST","/api/drift/dismiss",input,403).await; api(addr,"POST","/api/drift/rewrite",request,403).await; server.abort();
}

#[tokio::test]
async fn commit_without_worktree_edits_refreshes_dismissed_evidence() {
    let tmp = tempfile::tempdir().unwrap(); let cat = tempfile::tempdir().unwrap(); let root = tmp.path();
    let git = |args: &[&str]| {
        let r = std::process::Command::new("git").arg("-C").arg(root).args(["-c","user.name=Fixture","-c","user.email=fixture@example.invalid","-c","commit.gpgsign=false"]).args(args).output().unwrap();
        assert!(r.status.success(),"{}",String::from_utf8_lossy(&r.stderr));
    };
    git(&["init","-q"]); fs::write(root.join("manual.md"),"`RetiredName`\n").unwrap(); fs::write(root.join("code.rs"),"RetiredName\n").unwrap();
    git(&["add","-A"]); git(&["commit","-qm","before"]); fs::write(root.join("code.rs"),"replacement\n").unwrap();
    let (addr,server) = serve(root,&cat.path().join("catalog.json"),false).await;
    let report = ready(addr,"/api/drift").await;
    assert!(report["docs"][0]["findings"][0]["evidence"]["commit"].is_null());
    api(addr,"POST","/api/drift/dismiss",json!({"path":"manual.md","basis":report["docs"][0]["basis"],"dismissed":true}),200).await;
    git(&["add","code.rs"]); git(&["commit","-qm","declaration removed"]);
    tokio::time::timeout(Duration::from_secs(9),async {
        loop {
            let r = ready(addr,"/api/drift").await;
            if r["docs"][0]["findings"][0]["evidence"]["commit"]["subject"] == "declaration removed" { break; }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }).await.unwrap();
    server.abort();
}
