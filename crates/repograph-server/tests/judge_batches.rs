mod common;
use common::send;
use repograph_core::plugins::Registry;
use serde_json::{Value, json};
use std::{fs,net::SocketAddr,os::unix::fs::PermissionsExt,path::{Path,PathBuf},process::Command,time::{Duration,Instant}};

struct Api { addr:SocketAddr, handle:tokio::task::JoinHandle<std::io::Result<()>> }
impl Drop for Api { fn drop(&mut self) { self.handle.abort(); } }
impl Api {
    async fn open(root:&Path, read_only:bool) -> Self {
        let listener=tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap(); let addr=listener.local_addr().unwrap();
        let router=repograph_server::router(root.to_owned(),None,None,addr.port(),read_only,None).unwrap();
        Self {addr,handle:tokio::spawn(repograph_server::listen(listener,router))}
    }
    async fn call(&self, method:&str, url:&str, data:Value, status:u16) -> Value {
        let r=send(self.addr,method,url,"",&data.to_string()).await;
        assert_eq!(r.status,status,"{method} {url}: {}",String::from_utf8_lossy(&r.body)); r.json()
    }
    async fn get(&self,url:&str) -> Value {self.call("GET",url,Value::Null,200).await}
    async fn post(&self,url:&str,data:Value,status:u16) -> Value {self.call("POST",url,data,status).await}
    async fn plan(&self,work:&str,kinds:&[&str]) -> Value {self.post("/api/judge/plan",json!({"work":work,"kinds":kinds}),200).await}
    async fn start(&self,work:&str,kinds:&[&str],paid:bool) -> Value {
        let p=self.plan(work,kinds).await;
        self.post(if work=="draft" {"/api/taxonomy/drafts"}else{"/api/judge/batches"},json!({"token":p["token"],"allow_paid":paid}),202).await
    }
    async fn wait(&self,url:&str,goal:&str) -> Value {
        tokio::time::timeout(Duration::from_secs(12),async {loop {
            let p=self.get(url).await; assert_ne!(p["state"],"error","{p}"); if p["state"]==goal{return p;}
            tokio::time::sleep(Duration::from_millis(8)).await;
        }}).await.unwrap()
    }
}
fn project(home:&Path, name:&str, docs:&[String]) -> PathBuf {
    let root=home.join(name);fs::create_dir(&root).unwrap();
    fs::write(root.join("repograph.toml"),"[taxonomy]\nguide='guide.txt'\n[[taxonomy.docs]]\nid='one'\nlabel='One'\n[[taxonomy.docs]]\nid='two'\nlabel='Two'\n[[taxonomy.assets]]\nid='one'\nlabel='One'\n[[taxonomy.assets]]\nid='two'\nlabel='Two'\n").unwrap();
    fs::write(root.join("guide.txt"),"類別".repeat(1800)).unwrap();
    for p in docs {fs::write(root.join(p),format!("# {p}\n## Heading\n{}","文".repeat(1600))).unwrap();}
    let r=Registry::for_project(&root).unwrap();let package=home.join("package");
    if !package.is_dir() {
        fs::create_dir(&package).unwrap();
        fs::write(package.join("plugin.toml"),"id='test-judge'\nname='測試判讀'\ndescription='測試分類'\nauthor='Test'\nversion='1'\napi_version=1\nprogram='judge'\nextensions=[{point='judge',version=1,commands=['classify','estimate','draft_taxonomy']}]\npermissions=[{kind='read',target='samples',purpose='閱讀樣本'},{kind='exec',target='python3',purpose='執行測試'}]\n").unwrap();
        fs::write(package.join("judge"),concat!("#!/usr/bin/env python3\n",include_str!("fixtures/judge_batch.py"))).unwrap();
        fs::set_permissions(package.join("judge"),fs::Permissions::from_mode(0o700)).unwrap();
        r.install(&package).unwrap();
        let denied = home.join("no-read"); fs::create_dir(&denied).unwrap();
        let manifest=fs::read_to_string(package.join("plugin.toml")).unwrap().replace("test-judge","a-no-read").replace("{kind='read',target='samples',purpose='閱讀樣本'},", "");
        fs::write(denied.join("plugin.toml"),manifest).unwrap();fs::copy(package.join("judge"),denied.join("judge")).unwrap();
        r.install(&denied).unwrap();
    }
    for info in r.list(&[]).unwrap().0 {r.enable(&info.id,true,&info.revision).unwrap();}root
}
fn runtime() -> tokio::runtime::Runtime {tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().unwrap()}
#[test]
fn judge_lifecycle() {
    let Ok(home)=std::env::var("REPOGRAPH_JUDGE_TEST_HOME") else {
        let dir=tempfile::tempdir().unwrap();let mut child=Command::new(std::env::current_exe().unwrap());
        child.args(["--exact","judge_lifecycle","--nocapture"]).env("REPOGRAPH_JUDGE_TEST_HOME",dir.path()).env("HOME",dir.path());
        for (var,sub) in [("XDG_CONFIG_HOME","config"),("XDG_DATA_HOME","data"),("XDG_CACHE_HOME","cache"),("XDG_STATE_HOME","state")] {child.env(var,dir.path().join(sub));}
        assert!(child.status().unwrap().success());return;
    };
    let home=Path::new(&home);
    let root=project(home,"project",&["agree.md","low.md","none.md","single.md","split.md","paid1.md","paid2.md"].map(String::from));
    fs::write(root.join("secret.md"),"-----BEGIN PRIVATE KEY-----\nnot a real key\n-----END PRIVATE KEY-----").unwrap();
    image::RgbaImage::new(8,8).save(root.join("photo.png")).unwrap();
    runtime().block_on(async {
        let a=Api::open(&root,false).await;
        assert_eq!(a.get("/api/meta").await["judging"],json!({"plugin":"test-judge","label":"測試判讀","classify":true,"draft_taxonomy":true,"rerank":false}));
        let stale=a.plan("classify",&["docs"]).await;
        a.call("PATCH","/api/catalog/doc?path=agree.md",json!({"category":"one"}),200).await;
        a.post("/api/judge/batches",json!({"token":stale["token"],"allow_paid":true}),409).await;
        a.post("/api/undo",json!({}),200).await;
        let plan=a.plan("classify",&["assets","docs"]).await; assert_eq!(plan["items"],json!({"assets":1,"docs":7}));
        let url="/api/judge/batch";
        a.post("/api/judge/batches",json!({"token":plan["token"],"allow_paid":false}),202).await;
        let b=a.wait(url,"done").await;assert_eq!((b["agreed"].as_u64(),b["disputed"].as_u64(),b["failed"].as_u64()),(Some(2),Some(4),Some(2)),"{b}");assert_eq!(b["placed"],2);assert_eq!(b["undoable"],true);assert_eq!(b["cost_usd"],0.0);
        let t=a.get("/api/taxonomy").await;assert_eq!(t["counts"]["docs"]["disputed"],4);assert_eq!(t["counts"]["docs"]["unjudged"],2);
        let catalog=||serde_json::from_slice::<Value>(&fs::read(root.join(".repograph/catalog.json")).unwrap()).unwrap();
        assert_eq!(catalog()["docs"]["agree.md"]["second_opinion"]["accepted_first"]["model"],"free-a");
        let items=a.get("/api/judge/disputes?kind=docs").await["items"].as_array().unwrap().clone();
        assert_eq!(items[0]["path"],"low.md");assert_eq!(items[1]["second"]["category"],Value::Null);assert_eq!(items[2]["second"],Value::Null);assert_eq!(items[3]["second"]["category"],"two");
        let choices:Vec<_>=items.iter().map(|i|json!({"kind":i["kind"],"path":i["path"],"sha256":i["sha256"],"category":"two"})).collect();
        let mut stale=choices.clone(); stale[2]["sha256"]=json!("00".repeat(32));
        a.post("/api/judge/disputes/resolve",json!({"items":stale}),409).await;assert_eq!(a.get("/api/judge/disputes").await["total"],4);
        assert_eq!(a.post("/api/judge/disputes/resolve",json!({"items":choices}),200).await["item"]["placed"],4);assert_eq!(catalog()["docs"]["split.md"]["category_source"],"human");assert_eq!(a.get(url).await["undoable"],false);
        a.post("/api/undo",json!({}),200).await;assert_eq!(a.get(url).await["undoable"],true);assert_eq!(a.get("/api/judge/disputes").await["total"],4);
        a.post("/api/undo",json!({}),200).await;assert_eq!(a.get("/api/taxonomy").await["counts"]["docs"]["unjudged"],7);
        a.start("classify",&["docs"],true).await;let b=a.wait(url,"done").await;assert_eq!(b["cost_usd"],0.5);assert_eq!(b["placed"],3);assert_eq!(b["failed"],0);
        for kind in ["assets","docs"] {
            let d=a.start("draft",&[kind],false).await;let url=format!("/api/taxonomy/drafts/{}",d["id"].as_str().unwrap());let d=a.wait(&url,"ready").await;
            let nodes=d["nodes"].as_array().unwrap();assert!(nodes[1]["examples"].as_array().unwrap().len()<=4);assert!(nodes[1]["examples"][0]["path"].is_string());
            let route=format!("/api/taxonomy/{kind}");
            a.post(&route,json!({"label":"Changed"}),201).await;
            a.post(&format!("{url}/adopt"),json!({"nodes":nodes}),409).await;
            a.post("/api/undo",json!({}),200).await;
            let before=fs::read(root.join("repograph.toml")).unwrap();assert_eq!(a.post(&format!("{url}/adopt"),json!({"nodes":nodes}),200).await["item"]["created"],1);assert!(fs::read_to_string(root.join("repograph.toml")).unwrap().contains("one/draft"));
            assert_eq!(a.get(&url).await["state"], "ready");
            a.post(&format!("{url}/adopt"),json!({"nodes":nodes}),409).await;
            a.post("/api/undo",json!({}),200).await;assert_eq!(before,fs::read(root.join("repograph.toml")).unwrap());
            assert_eq!(a.get(&url).await["nodes"], json!(nodes));
            assert_eq!(a.post(&format!("{url}/adopt"),json!({"nodes":nodes}),200).await["item"]["created"],1);
            a.call("DELETE", &url, Value::Null, 200).await;
            a.call("GET", &url, Value::Null, 404).await;
            a.post("/api/undo",json!({}),200).await;assert_eq!(before,fs::read(root.join("repograph.toml")).unwrap());
        }
        let ro=Api::open(&root,true).await;ro.post("/api/judge/plan",json!({"work":"classify","kinds":["docs"]}),403).await;
    });
    let root=project(home,"uncategorized",&["loose.md".into()]);
    fs::write(root.join("repograph.toml"),"[[taxonomy.assets]]\nid='one'\nlabel='One'\n").unwrap();
    runtime().block_on(async {let a=Api::open(&root,false).await;
        a.post("/api/judge/plan",json!({"work":"classify","kinds":["docs"]}),400).await;
        a.plan("draft",&["docs"]).await;
    });
    let root=project(home,"paused",&(0..8).map(|n|format!("slow{n}.md")).collect::<Vec<_>>());
    let id=runtime().block_on(async {let a=Api::open(&root,false).await;let b=a.start("classify",&["docs"],false).await;
        loop {if a.get("/api/judge/batch").await["done"].as_u64().unwrap()>0 {break;}tokio::time::sleep(Duration::from_millis(10)).await;}
        b["id"].as_str().unwrap().to_owned()
    });
    runtime().block_on(async {let a=Api::open(&root,false).await; assert_eq!(a.get("/api/judge/batch").await["state"],"paused");
        let plan=a.plan("draft",&["docs"]).await; a.post("/api/taxonomy/drafts",json!({"token":plan["token"],"allow_paid":false}),409).await;
        a.post(&format!("/api/judge/batches/{id}/resume"),json!({}),200).await;a.post(&format!("/api/judge/batches/{id}/cancel"),json!({}),200).await;
        let b=a.wait("/api/judge/batch","cancelled").await;let placed=b["placed"].as_u64().unwrap();assert!(placed>0 && placed<8);assert_eq!(b["done"],placed);assert_eq!(b["undoable"],true);
    });
    let root=project(home,"credit",&["paid-flight-a.md","paid-flight-b.md"].map(String::from));
    let id=runtime().block_on(async {
        let a=Api::open(&root,false).await;
        let b=a.start("classify",&["docs"],true).await;
        let parent=fs::read_dir(home.join("data/repograph/judge")).unwrap().flatten().find(|dir|dir.file_name().to_string_lossy().starts_with("credit-")).unwrap().path();
        tokio::time::timeout(Duration::from_secs(2),async {loop {
            let state:Value=serde_json::from_slice(&fs::read(parent.join("state.json")).unwrap()).unwrap();
            if state["reserved"] == 0.125 { assert_eq!(state["info"]["done"],0);break; }
            tokio::time::sleep(Duration::from_millis(4)).await;
        }}).await.unwrap();
        b["id"].as_str().unwrap().to_owned()
    });
    runtime().block_on(async {
        let a=Api::open(&root,false).await;
        let p=a.get("/api/judge/batch").await;assert_eq!(p["state"],"paused");assert_eq!(p["cost_usd"],0.125);assert_eq!(p["max_usd"],0.5);
        a.post(&format!("/api/judge/batches/{id}/resume"),json!({}),200).await;
        let b=a.wait("/api/judge/batch","done").await;assert_eq!(b["cost_usd"],0.5);assert_eq!(b["agreed"],1);assert_eq!(b["disputed"],1);
    });
    let root=project(home,"between",&[String::from("paid-lanecount.md")]);
    let (id, first_answer)=runtime().block_on(async {
        let a=Api::open(&root,false).await;
        let b=a.start("classify",&["docs"],true).await;
        let dir=fs::read_dir(home.join("data/repograph/judge")).unwrap().flatten().find(|d|d.file_name().to_string_lossy().starts_with("between-")).unwrap().path();
        let first=tokio::time::timeout(Duration::from_secs(3),async {loop {
            let state:Value=serde_json::from_slice(&fs::read(dir.join("state.json")).unwrap()).unwrap();
            if state["current"]["first"]["answer"].is_object() && state["reserved"] == 0.125 {
                assert_eq!(state["current"]["second"],Value::Null);
                break state["current"]["first"]["answer"]["reason"].clone();
            }
            tokio::time::sleep(Duration::from_millis(4)).await;
        }}).await.unwrap();
        (b["id"].as_str().unwrap().to_owned(), first)
    });
    runtime().block_on(async {
        let a=Api::open(&root,false).await;
        assert_eq!(a.get("/api/judge/batch").await["cost_usd"],0.1875);
        a.post(&format!("/api/judge/batches/{id}/resume"),json!({}),200).await;
        let b=a.wait("/api/judge/batch","done").await;
        assert_eq!(b["cost_usd"],0.25);assert_eq!(b["agreed"],1);
        let catalog:Value=serde_json::from_slice(&fs::read(root.join(".repograph/catalog.json")).unwrap()).unwrap();
        assert_eq!(catalog["docs"]["paid-lanecount.md"]["second_opinion"]["accepted_first"]["reason"],first_answer);
    });
    let root=project(home,"measure",&(0..500).map(|n|format!("file{n}.md")).collect::<Vec<_>>());
    runtime().block_on(async {let a=Api::open(&root,false).await;a.get("/api/taxonomy").await;let t=Instant::now();let p=a.plan("classify",&["docs"]).await;assert_eq!(p["items"]["docs"],500);println!("plan-500: {:?}",t.elapsed());});
}
