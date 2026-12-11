#![cfg(target_os = "linux")]

mod common;
use common::send;
use repograph_core::plugins::Registry;
use serde_json::{Value, json};
use std::{fs,net::SocketAddr,os::unix::fs::PermissionsExt,path::{Path,PathBuf},process::Command,time::{Duration,Instant}};

struct Api { addr:SocketAddr, handle:tokio::task::JoinHandle<std::io::Result<()>> }
impl Drop for Api { fn drop(&mut self) { self.handle.abort(); } }
impl Api {
    async fn open(root:&Path, read_only:bool) -> Self {Self::serve(root,None,read_only).await}
    async fn serve(root:&Path, catalog:Option<&Path>, read_only:bool) -> Self {
        let listener=tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap(); let addr=listener.local_addr().unwrap();
        let router=repograph_server::router(root.to_owned(),None,catalog,addr.port(),read_only,None).unwrap();
        Self {addr,handle:tokio::spawn(repograph_server::listen(listener,router))}
    }
    async fn call(&self, method:&str, url:&str, data:Value, status:u16) -> Value {
        let r=send(self.addr,method,url,"",&data.to_string()).await;
        assert_eq!(r.status,status,"{method} {url}: {}",String::from_utf8_lossy(&r.body)); r.json()
    }
    async fn get(&self,url:&str) -> Value {self.call("GET",url,Value::Null,200).await}
    async fn post(&self,url:&str,data:Value,status:u16) -> Value {self.call("POST",url,data,status).await}
    async fn plan(&self,kinds:&[&str]) -> Value {self.post("/api/judge/plan",json!({"work":"classify","kinds":kinds}),200).await}
    async fn start(&self,kinds:&[&str],paid:bool) -> Value {
        let p=self.plan(kinds).await;
        self.post("/api/judge/batches",json!({"token":p["token"],"allow_paid":paid}),202).await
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
    let root=project(home,"project",&["agree.md","low.md","none.md","plain.md","paid1.md","paid2.md"].map(String::from));
    fs::write(root.join("secret.md"),"-----BEGIN PRIVATE KEY-----\nnot a real key\n-----END PRIVATE KEY-----").unwrap();
    image::RgbaImage::new(8,8).save(root.join("photo.png")).unwrap();
    runtime().block_on(async {
        let a=Api::open(&root,false).await;
        assert_eq!(a.get("/api/meta").await["judging"],json!({"plugin":"test-judge","label":"測試判讀","classify":true,"draft_taxonomy":true,"rerank":false}));
        let stale=a.plan(&["docs"]).await;
        a.call("PATCH","/api/catalog/doc?path=agree.md",json!({"category":"one"}),200).await;
        a.post("/api/judge/batches",json!({"token":stale["token"],"allow_paid":true}),409).await;
        a.post("/api/undo",json!({}),200).await;
        let plan=a.plan(&["assets","docs"]).await; assert_eq!(plan["items"],json!({"assets":1,"docs":6})); assert_eq!(plan["bootstrap"],json!([]));
        let url="/api/judge/batch";
        a.post("/api/judge/batches",json!({"token":plan["token"],"allow_paid":false}),202).await;
        let b=a.wait(url,"done").await;assert_eq!((b["agreed"].as_u64(),b["disputed"].as_u64(),b["failed"].as_u64()),(Some(3),Some(2),Some(2)),"{b}");assert_eq!(b["placed"],3);assert_eq!(b["undoable"],true);assert_eq!(b["cost_usd"],0.0);
        let t=a.get("/api/taxonomy").await;assert_eq!(t["counts"]["docs"]["disputed"],2);assert_eq!(t["counts"]["docs"]["unjudged"],2);
        let catalog=||serde_json::from_slice::<Value>(&fs::read(root.join(".repograph/catalog.json")).unwrap()).unwrap();
        assert_eq!(catalog()["docs"]["agree.md"]["category"],"one");assert_eq!(catalog()["docs"]["agree.md"]["category_source"],"agent");assert_eq!(catalog()["docs"]["agree.md"]["second_opinion"],Value::Null);
        let items=a.get("/api/judge/disputes?kind=docs").await["items"].as_array().unwrap().clone();
        assert_eq!(items[0]["path"],"low.md");assert_eq!(items[0]["first"]["category"],"one");assert_eq!(items[0]["second"],Value::Null);
        assert_eq!(items[1]["path"],"none.md");assert_eq!(items[1]["first"]["category"],Value::Null);
        let choices:Vec<_>=items.iter().map(|i|json!({"kind":i["kind"],"path":i["path"],"sha256":i["sha256"],"category":"two"})).collect();
        let mut stale=choices.clone(); stale[1]["sha256"]=json!("00".repeat(32));
        a.post("/api/judge/disputes/resolve",json!({"items":stale}),409).await;assert_eq!(a.get("/api/judge/disputes").await["total"],2);
        assert_eq!(a.post("/api/judge/disputes/resolve",json!({"items":choices}),200).await["item"]["placed"],2);assert_eq!(catalog()["docs"]["low.md"]["category_source"],"human");assert_eq!(a.get(url).await["undoable"],false);
        a.post("/api/undo",json!({}),200).await;assert_eq!(a.get(url).await["undoable"],true);assert_eq!(a.get("/api/judge/disputes").await["total"],2);
        a.post("/api/undo",json!({}),200).await;assert_eq!(a.get("/api/taxonomy").await["counts"]["docs"]["unjudged"],6);
        a.start(&["docs"],true).await;let b=a.wait(url,"done").await;assert_eq!(b["cost_usd"],0.25);assert_eq!(b["placed"],4);assert_eq!(b["failed"],0);
        let ro=Api::open(&root,true).await;ro.post("/api/judge/plan",json!({"work":"classify","kinds":["docs"]}),403).await;
    });
    let root=project(home,"fresh",&["a.md".into(),"b.md".into()]);
    fs::write(root.join("repograph.toml"),"[taxonomy]\nguide='guide.txt'\n").unwrap();
    image::RgbaImage::new(8,8).save(root.join("photo.png")).unwrap();
    runtime().block_on(async {
        let a=Api::open(&root,false).await;
        let before=fs::read(root.join("repograph.toml")).unwrap();
        let plan=a.plan(&["assets","docs"]).await;assert_eq!(plan["bootstrap"],json!(["assets","docs"]));assert_eq!(plan["paid"]["max_usd"],0.125*3.0+0.25);
        a.post("/api/judge/batches",json!({"token":plan["token"],"allow_paid":false}),202).await;
        let b=a.wait("/api/judge/batch","done").await;assert_eq!((b["agreed"].as_u64(),b["disputed"].as_u64(),b["failed"].as_u64()),(Some(3),Some(0),Some(0)),"{b}");
        let config=fs::read_to_string(root.join("repograph.toml")).unwrap();assert_eq!(config.matches("one/draft").count(),2,"{config}");
        assert_eq!(a.get("/api/taxonomy").await["counts"]["docs"]["unjudged"],0);
        a.post("/api/undo",json!({}),200).await;assert_eq!(a.get("/api/taxonomy").await["counts"]["docs"]["unjudged"],2);assert_eq!(a.get("/api/judge/batch").await["undoable"],true);
        a.post("/api/undo",json!({}),200).await;a.post("/api/undo",json!({}),200).await;assert_eq!(before,fs::read(root.join("repograph.toml")).unwrap());
    });
    let root=project(home,"noconfig",&["a.md".into(),"b.md".into()]);
    fs::remove_file(root.join("repograph.toml")).unwrap();
    let catalog=home.join("noconfig-data/catalog.json");fs::create_dir_all(catalog.parent().unwrap()).unwrap();
    runtime().block_on(async {
        let a=Api::serve(&root,Some(&catalog),false).await;
        a.get("/api/taxonomy").await;assert_eq!(a.get("/api/meta").await["config_creatable"],true);
        let plan=a.plan(&["docs"]).await;assert_eq!(plan["bootstrap"],json!(["docs"]));
        a.post("/api/judge/batches",json!({"token":plan["token"],"allow_paid":false}),202).await;
        let b=a.wait("/api/judge/batch","done").await;assert_eq!((b["agreed"].as_u64(),b["failed"].as_u64()),(Some(2),Some(0)),"{b}");
        let config=fs::read_to_string(catalog.with_file_name("repograph.toml")).unwrap();assert_eq!(config.matches("one/draft").count(),1,"{config}");
        assert!(!root.join("repograph.toml").exists());
        assert_eq!(a.get("/api/taxonomy").await["counts"]["docs"]["unjudged"],0);
    });
    let root=project(home,"uncategorized",&["loose.md".into()]);
    fs::write(root.join("repograph.toml"),"[[taxonomy.assets]]\nid='one'\nlabel='One'\n").unwrap();
    runtime().block_on(async {let a=Api::open(&root,false).await;
        assert_eq!(a.plan(&["docs"]).await["bootstrap"],json!(["docs"]));
        a.post("/api/judge/plan",json!({"work":"draft","kinds":["docs"]}),400).await;
    });
    let root=project(home,"paused",&(0..8).map(|n|format!("slow{n}.md")).collect::<Vec<_>>());
    let id=runtime().block_on(async {let a=Api::open(&root,false).await;let b=a.start(&["docs"],false).await;
        loop {if a.get("/api/judge/batch").await["done"].as_u64().unwrap()>0 {break;}tokio::time::sleep(Duration::from_millis(10)).await;}
        b["id"].as_str().unwrap().to_owned()
    });
    runtime().block_on(async {let a=Api::open(&root,false).await; assert_eq!(a.get("/api/judge/batch").await["state"],"paused");
        let plan=a.plan(&["docs"]).await; a.post("/api/judge/batches",json!({"token":plan["token"],"allow_paid":false}),409).await;
        a.post(&format!("/api/judge/batches/{id}/resume"),json!({}),200).await;a.post(&format!("/api/judge/batches/{id}/cancel"),json!({}),200).await;
        let b=a.wait("/api/judge/batch","cancelled").await;let placed=b["placed"].as_u64().unwrap();assert!(placed>0 && placed<8);assert_eq!(b["done"],placed);assert_eq!(b["undoable"],true);
    });
    let root=project(home,"credit",&["paid-flight-a.md","paid-flight-b.md"].map(String::from));
    let id=runtime().block_on(async {
        let a=Api::open(&root,false).await;
        let b=a.start(&["docs"],true).await;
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
        let p=a.get("/api/judge/batch").await;assert_eq!(p["state"],"paused");assert_eq!(p["cost_usd"],0.125);assert_eq!(p["max_usd"],0.25);
        a.post(&format!("/api/judge/batches/{id}/resume"),json!({}),200).await;
        let b=a.wait("/api/judge/batch","done").await;assert_eq!(b["cost_usd"],0.375);assert_eq!(b["agreed"],2);assert_eq!(b["failed"],0);
    });
    let root=project(home,"measure",&(0..500).map(|n|format!("file{n}.md")).collect::<Vec<_>>());
    runtime().block_on(async {let a=Api::open(&root,false).await;a.get("/api/taxonomy").await;let t=Instant::now();let p=a.plan(&["docs"]).await;assert_eq!(p["items"]["docs"],500);println!("plan-500: {:?}",t.elapsed());});
}
