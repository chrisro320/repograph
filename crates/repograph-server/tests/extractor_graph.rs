#![cfg(target_os = "linux")]

mod common;

use common::send;
use repograph_core::plugins::{Point, Registry};
use serde_json::{Value, json};
use std::{fs, net::SocketAddr, os::unix::fs::PermissionsExt, path::{Path, PathBuf}, process::Command, time::Duration};

async fn call(addr: SocketAddr, method: &str, url: &str, body: &str) -> Value {
    let reply = send(addr, method, url, "", body).await;
    let value = reply.json();
    assert_eq!(reply.status, 200, "{method} {url}: {value}");
    value
}

async fn extracted(addr: SocketAddr, target: &str) -> Value {
    tokio::time::timeout(Duration::from_secs(8), async {
        loop {
            let detail = call(addr, "GET", "/api/extracts?path=input.csv", "").await;
            if detail["contributions"][0]["facets"]["target"] == target { return detail; }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    }).await.expect("extractor published the expected content generation")
}

fn package(dir: &Path) {
    fs::create_dir(dir).unwrap();
    let manifest = include_str!("../../../docs/architecture/reference-plugins/ref-inspector-py/plugin.toml");
    fs::write(dir.join("plugin.toml"), manifest.replace("extensions = [\"csv\"]", "extensions = [\"csv\", \"md\"]\ncontext = [\"**/*.cfg\"]")).unwrap();
    let worker = dir.join("worker.py");
    fs::write(&worker, r#"#!/usr/bin/env python3
import json,sys
from pathlib import Path
for raw in sys.stdin:
    q=json.loads(raw)
    if q['method']=='handshake':
        result={'protocol_version':1,'capabilities':[],'ignored_optional_capabilities':[]}
    else:
        items=[]
        for f in q['params']['files']:
            p=f['path']
            if p=='guide.md':
                items.append({'path':p,'facets':{},'refs':[{'target':'input.csv','kind':'duplicate','line':1}]})
            if p!='input.csv': continue
            target=Path('/repo/options.cfg').read_text().strip()+'.png'
            items.append({'path':p,'facets':{'target':target,'nonce':__import__('uuid').uuid4().hex},'symbols':['legacy',{'name':'icon','kind':'slot','line':3,'scope':'page'}], 'refs':[{'target':'fallback.png','alternatives':[target],'kind':'asset','line':4},{'target':'missing.png','kind':'example','line':7,'strength':'informal'},{'target':'ignored.png','kind':'asset','line':9}]})
            items[-1]['text_excerpt']='Title\nextracted '+target
        result={'items':items}
    print(json.dumps({'id':q['id'],'ok':True,'result':result}),flush=True)
"#).unwrap();
    fs::set_permissions(worker, fs::Permissions::from_mode(0o700)).unwrap();
}

#[test]
fn extractor_graph_lifecycle() {
    let Ok(home) = std::env::var("REPOGRAPH_EXTRACTOR_TEST_HOME") else {
        let home = tempfile::tempdir().unwrap();
        assert!(Command::new(std::env::current_exe().unwrap()).args(["--exact", "extractor_graph_lifecycle", "--nocapture"])
            .env("REPOGRAPH_EXTRACTOR_TEST_HOME", home.path()).env("HOME", home.path())
            .env("XDG_CONFIG_HOME", home.path().join("config")).env("XDG_DATA_HOME", home.path().join("data"))
            .env("XDG_CACHE_HOME", home.path().join("cache")).status().unwrap().success());
        return;
    };
    let home = PathBuf::from(home);
    let root = home.join("repo");
    fs::create_dir(&root).unwrap();
    fs::write(root.join("input.csv"), "first").unwrap();
    fs::write(root.join("options.cfg"), "first").unwrap();
    fs::write(root.join(".gitignore"), "ignored.png\n").unwrap();
    fs::create_dir(root.join(".git")).unwrap();
    fs::write(root.join("ignored.png"), b"ignored").unwrap();
    fs::write(root.join("empty.csv"), "first").unwrap();
    fs::write(root.join("first.png"), b"first image").unwrap();
    fs::write(root.join("second.png"), b"second image").unwrap();
    fs::write(root.join("guide.md"), "[index](input.csv)").unwrap();
    let config = home.join("graph.toml");
    fs::write(&config, "[[modules.groups]]\nid='pictures'\nlabel='Pictures'\npaths=['first.png','second.png']\n").unwrap();
    let catalog = home.join("catalog.json");
    let mut basket = repograph_core::api::CatalogFile::default();
    basket.assets.entry("first.png".into()).or_default().cleanup = Some(repograph_core::api::Cleanup::ToClean);
    fs::write(&catalog, serde_json::to_vec(&basket).unwrap()).unwrap();
    let dir = home.join("package");
    package(&dir);
    let registry = Registry::for_project(&root).unwrap();
    let id = registry.install(&dir).unwrap();
    let revision = registry.list(&[]).unwrap().0.remove(0).revision;
    registry.enable(&id, true, &revision).unwrap();
    tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = l.local_addr().unwrap();
        let router = repograph_server::router(root.clone(), Some(&config), Some(&catalog), addr.port(), false, None).unwrap();
        let server = tokio::spawn(repograph_server::listen(l, router));
        let detail = extracted(addr, "first.png").await;
        let origin = json!({"plugin_id":id, "revision":revision});
        assert_eq!(detail["contributions"][0]["origin"], origin);
        assert_eq!(detail["contributions"][0]["symbols"], json!([
            {"name":"legacy","line":null,"scope":null,"kind":null}, {"name":"icon","kind":"slot","line":3,"scope":"page"}]));
        assert_eq!(call(addr,"GET","/api/extracts?path=empty.csv","").await["contributions"], json!([]));
        let declarations = call(addr,"GET","/api/search?kind=symbols&q=icn","").await;
        assert_eq!(declarations["symbols"], json!([{"path":"input.csv","name":"icon","kind":"slot","line":3,"scope":"page","origin":origin}]));
        let text = call(addr,"GET","/api/search?kind=text&q=extracted","").await;
        assert_eq!(text["text"], json!([{"path":"input.csv","excerpt":id,"line":2,"column":1,"snippet":"extracted first.png","ranges":[[0,9]]}]));
        let excerpt_url = format!("/api/search/excerpt?path=input.csv&plugin={id}");
        assert_eq!(call(addr,"GET",&excerpt_url,"").await["content"], "Title\nextracted first.png");
        let meta = call(addr,"GET","/api/meta","").await;
        let parent = Path::new(meta["cache_dir"].as_str().unwrap()).join("derived").join(&id);
        let generation = fs::read_dir(&parent).unwrap().next().unwrap().unwrap().path();
        let negative = generation.join("files/empty.csv");
        let cached = fs::read_dir(negative).unwrap().next().unwrap().unwrap().path();
        assert_eq!(fs::read(&cached).unwrap(), b"null");
        let inbound = call(addr,"GET","/api/refs?path=input.csv","").await;
        assert_eq!(inbound["inbound"].as_array().unwrap().len(), 1);
        assert!(inbound["inbound"][0].get("origin").is_none());
        assert!(inbound["outbound"].as_array().unwrap().iter().any(|r| r["raw"] == "ignored.png" && r["target_type"] == "external" && r["broken"] == false));
        let offline = || {
            let settings = repograph_core::config::Settings::load(&root, None).unwrap();
            let repo = repograph_core::scan::Repo::scan(root.clone(), settings).unwrap();
            repograph_core::refs::index::RefIndex::scan_cached(&repo).unwrap()
        };
        let cached_graph = offline();
        assert_eq!(cached_graph.outbound_file("guide.md").len(), 1);
        assert!(cached_graph.outbound_file("input.csv").iter().any(|r| r.target.as_deref() == Some("first.png") && r.origin.is_some()));
        let panel = parent.join(&revision).join("panel.json");
        fs::create_dir_all(panel.parent().unwrap()).unwrap();
        fs::write(&panel, b"{}").unwrap();
        let refs = call(addr,"GET","/api/refs?path=first.png","").await;
        let hit = &refs["inbound"][0];
        assert_eq!(hit["origin"], origin);
        assert_eq!((&hit["kind"], &hit["line"], &hit["strength"]), (&json!("extractor:asset"), &json!(4), &json!("formal")));
        let hygiene = call(addr,"GET","/api/hygiene","").await;
        assert!(!hygiene["orphans"].as_array().unwrap().iter().any(|r| r["path"] == "first.png"));
        assert!(hygiene["broken"].as_array().unwrap().iter().any(|r| r["target"] == "missing.png" && r["origin"] == origin && r["strength"] == "informal"));
        let plan = call(addr,"GET","/api/cleanup/plan","").await;
        assert_eq!(plan["items"][0]["evidence"]["hard"][0]["origin"], origin);
        let reasons = plan["items"][0]["reasons"].as_array().unwrap();
        assert!(reasons.contains(&json!("used")));
        let other: Vec<_> = reasons.iter().filter(|r| **r != "used").collect();
        let request = json!({"reason":"test","items":[{"path":"first.png","sha256":plan["items"][0]["sha256"],"acknowledge_reasons":other}]});
        let applied = call(addr,"POST","/api/cleanup/apply",&request.to_string()).await;
        assert_eq!(applied["skipped"][0]["reason"], "protected");
        extracted(addr, "first.png").await;
        let enabled = format!("/api/plugins/{id}/enabled");
        let graph = || call(addr, "GET", "/api/modules", "");
        let to_pictures = |graph: &Value| graph["edges"].as_array().unwrap().iter()
            .any(|e| e["from"] == "loose:." && e["to"] == "group:pictures");
        assert!(to_pictures(&graph().await));
        let completed = call(addr, "GET", "/api/meta", "").await["scan"]["completed_at"].clone();
        call(addr,"PUT",&enabled,&json!({"enabled":false,"revision":revision}).to_string()).await;
        assert_eq!(call(addr,"GET","/api/refs?path=first.png","").await["inbound"], json!([]));
        assert_eq!(call(addr,"GET","/api/extracts?path=input.csv","").await["contributions"], json!([]));
        assert_eq!(call(addr,"GET","/api/search?kind=symbols&q=icn","").await["symbols"], json!([]));
        assert!(!to_pictures(&graph().await));
        assert_eq!(send(addr,"GET",&excerpt_url,"","").await.status, 404);
        let builtin = call(addr,"GET","/api/refs?path=input.csv","").await;
        assert_eq!(builtin["inbound"][0]["from"], "guide.md");
        assert!(builtin["inbound"][0].get("origin").is_none());
        assert_eq!(call(addr,"GET","/api/cleanup/plan","").await["items"][0]["reasons"], json!(other));
        call(addr,"PUT",&enabled,&json!({"enabled":true,"revision":revision}).to_string()).await;
        let cached_detail = extracted(addr, "first.png").await;
        assert_eq!(cached_detail["contributions"][0]["facets"]["nonce"], detail["contributions"][0]["facets"]["nonce"]);
        assert!(to_pictures(&graph().await));
        assert_eq!(call(addr, "GET", "/api/meta", "").await["scan"]["completed_at"], completed);
        let file_cache = fs::read_dir(generation.join("files/input.csv")).unwrap().next().unwrap().unwrap().path();
        fs::remove_file(file_cache).unwrap();
        fs::write(root.join("unrelated.txt"), "unrelated").unwrap();
        call(addr,"POST","/api/rescan","").await;
        tokio::time::timeout(Duration::from_secs(5), async {
            while call(addr, "GET", "/api/meta", "").await["scan"]["completed_at"] == completed {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        }).await.unwrap();
        assert_eq!(call(addr,"GET","/api/extracts?path=input.csv","").await["contributions"][0]["facets"]["nonce"], detail["contributions"][0]["facets"]["nonce"]);
        assert!(to_pictures(&graph().await));
        fs::write(root.join("options.cfg"), "second").unwrap();
        call(addr,"POST","/api/rescan","").await;
        extracted(addr, "second.png").await;
        assert!(!generation.exists());
        assert!(panel.is_file());
        assert!(offline().outbound_file("input.csv").iter().any(|r| r.target.as_deref() == Some("second.png") && r.origin.is_some()));
        assert_eq!(call(addr,"GET","/api/refs?path=first.png","").await["inbound"], json!([]));
        assert_eq!(call(addr,"GET","/api/refs?path=second.png","").await["inbound"][0]["origin"], origin);
        registry.install(&dir).unwrap();
        let updated = registry.list(&[]).unwrap().0.remove(0).revision;
        assert_ne!(updated, revision);
        let rebuilt = extracted(addr, "second.png").await;
        assert_eq!(rebuilt["contributions"][0]["origin"]["revision"], updated);
        let hits = call(addr,"GET","/api/refs?path=second.png","").await;
        assert!(hits["inbound"].as_array().unwrap().iter().all(|r| r["origin"]["revision"] == updated));
        call(addr,"DELETE",&format!("/api/plugins/{id}"),"").await;
        assert_eq!(call(addr,"GET","/api/refs?path=second.png","").await["inbound"], json!([]));
        server.abort();
    });
}

#[test]
fn malformed_extractor_rows_fail_the_batch() {
    for (key, entry) in [("symbols",json!({"kind":"x"})),("symbols",json!({"name":"x","line":0})),
        ("refs",json!({"target":"a","kind":"x","alternatives":[42]})),
        ("refs",json!({"target":"a","kind":"x","strength":"unknown"})),("refs",json!({"target":"a","kind":"x","typo":1}))] {
        let mut row = json!({"path":"a","facets":{}});
        row[key] = json!([entry]);
        assert!(repograph_server::runtime::entries(Point::Extractor,json!({"items":[row]})).is_err());
    }
}
