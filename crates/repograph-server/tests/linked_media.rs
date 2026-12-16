#![cfg(target_os = "linux")]

mod common;
use common::{Reply, send};
use repograph_core::{config::Settings, scan::Repo};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{fs, net::SocketAddr, os::unix::fs::symlink, path::Path, process::Command};

const ALIAS: &str = "art/source";
const PSD: &str = "art/source/painting.psd";
const CHOICE: &str = "/api/project/linked-media";

fn photoshop(version: u16, red: u8) -> Vec<u8> {
    let mut data = b"8BPS".to_vec();
    data.extend(version.to_be_bytes());
    data.extend([0; 6]);
    data.extend(4u16.to_be_bytes());
    data.extend(2u32.to_be_bytes());
    data.extend(2u32.to_be_bytes());
    data.extend(8u16.to_be_bytes());
    data.extend(3u16.to_be_bytes());
    data.extend(vec![0; if version == 2 { 16 } else { 12 }]);
    data.extend(1u16.to_be_bytes());
    for _ in 0..8 {
        if version == 2 { data.extend(3u32.to_be_bytes()); } else { data.extend(3u16.to_be_bytes()); }
    }
    for value in [red, 50, 100, 200] {
        for _ in 0..2 { data.extend([1, value, value]); }
    }
    data
}

struct Server(SocketAddr, tokio::task::JoinHandle<std::io::Result<()>>);
impl Drop for Server { fn drop(&mut self) { self.1.abort(); } }
impl Server {
    async fn open(root: &Path, read_only: bool) -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = repograph_server::router(root.into(), None, None, addr.port(), read_only, None).unwrap();
        let server = Self(addr, tokio::spawn(repograph_server::listen(listener, app)));
        server.get("/api/assets").await;
        server
    }
    async fn call(&self, method: &str, path: &str, body: Value, status: u16) -> Value {
        let reply = send(self.0, method, path, "", &body.to_string()).await;
        assert_eq!(reply.status, status, "{method} {path}: {}", String::from_utf8_lossy(&reply.body));
        reply.json()
    }
    async fn get(&self, path: &str) -> Value { self.call("GET", path, Value::Null, 200).await }
    async fn raw(&self, path: &str) -> Reply { send(self.0, "GET", path, "", "").await }
    async fn denied(&self, path: &str) {
        let reply = self.raw(path).await;
        assert!(matches!(reply.status, 400 | 404 | 409), "{path}: {}", reply.status);
    }
    async fn choose(&self, target: &Path, enabled: bool) {
        let input = json!({"path": ALIAS, "target": target, "enabled": enabled});
        assert_eq!(self.call("PUT", CHOICE, input.clone(), 200).await, input);
    }
}

fn project(root: &Path, target: &Path) {
    fs::create_dir_all(root.join("art")).unwrap();
    symlink(target, root.join(ALIAS)).unwrap();
    fs::write(root.join("repograph.toml"), "[scan]\ninclude=['art/source']\nexclude=['blocked']\n[kinds]\ntxt='image'\n[[taxonomy.assets]]\nid='drawings'\nlabel='Drawings'\n").unwrap();
    image::RgbImage::new(2, 2).save(root.join("local.png")).unwrap();
}

#[test]
fn linked_media_consent() {
    let Some(home) = std::env::var_os("REPOGRAPH_LINKED_TEST_HOME") else {
        let home = tempfile::tempdir().unwrap();
        let mut child = Command::new(std::env::current_exe().unwrap());
        child.args(["--exact", "linked_media_consent", "--nocapture"]).env("REPOGRAPH_LINKED_TEST_HOME", home.path()).env("HOME", home.path());
        for (var, dir) in [("XDG_CONFIG_HOME", "config"), ("XDG_DATA_HOME", "data"), ("XDG_CACHE_HOME", "cache"), ("XDG_STATE_HOME", "state")] {
            child.env(var, home.path().join(dir));
        }
        assert!(child.status().unwrap().success());
        return;
    };
    tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(exercise(Path::new(&home)));
}

async fn exercise(home: &Path) {
    let root = home.join("project");
    let target = home.join("原稿 資料夾");
    let other = home.join("other");
    let psd = photoshop(1, 21);
    for dir in [target.join("nested"), target.join(".git"), target.join("blocked"), other.clone(), home.join("notes")] {
        fs::create_dir_all(dir).unwrap();
    }
    for file in ["painting.psd", ".git/private.psd", "blocked/ignored.psd", "hidden.txt"] { fs::write(target.join(file), &psd).unwrap(); }
    fs::write(target.join("nested/large.PSB"), photoshop(2, 73)).unwrap();
    fs::write(target.join("fake.png"), "file contents").unwrap();
    fs::write(other.join("painting.psd"), photoshop(1, 244)).unwrap();
    fs::write(home.join("notes/notes.md"), "text").unwrap();
    symlink(&other, target.join("escape")).unwrap();
    symlink(other.join("painting.psd"), target.join("bypass.psd")).unwrap();
    project(&root, &target);
    symlink(target.join(".git"), root.join("git-alias")).unwrap();
    symlink(home.join("notes"), root.join("notes")).unwrap();
    symlink(target.join("painting.psd"), root.join("single.psd")).unwrap();
    let app = Server::open(&root, false).await;
    assert_eq!(app.get("/api/meta").await["linked_media"], json!([{"path":ALIAS,"target":target,"enabled":false}]));
    assert_eq!(app.get("/api/assets").await["total"], 1);
    for endpoint in ["file", "asset", "thumb"] { app.denied(&format!("/api/{endpoint}?path={PSD}")).await; }
    for bad in [json!({"path":ALIAS,"target":other,"enabled":true}), json!({"path":"../other","target":other,"enabled":true}), json!({"path":"git-alias","target":target.join(".git"),"enabled":true})] {
        app.call("PUT", CHOICE, bad, 400).await;
    }
    app.choose(&target, true).await;
    assert_eq!(app.get("/api/meta").await["linked_media"][0]["enabled"], true);
    assert_eq!(app.get("/api/assets?q=art/source/").await["total"], 2);
    assert_eq!(app.get("/api/search?q=painting&kind=files").await["files"][0]["path"], PSD);
    assert_eq!(app.get("/api/tree?path=art/source").await["children"].as_array().unwrap().len(), 2);
    let item = app.get(&format!("/api/asset?path={PSD}")).await;
    assert_eq!((item["linked"].as_bool(), item["width"].as_u64(), item["height"].as_u64()), (Some(true), Some(2), Some(2)));
    assert_eq!(app.raw(&format!("/api/file?path={PSD}")).await.body, psd);
    for path in [PSD, "art/source/nested/large.PSB"] {
        for query in ["w=320", "full=1"] {
            let reply = app.raw(&format!("/api/thumb?path={path}&{query}")).await;
            assert_eq!(reply.status, 200, "{}", String::from_utf8_lossy(&reply.body));
            assert!(!reply.headers.contains("immutable"));
            let image = image::load_from_memory(&reply.body).unwrap().to_rgba8();
            assert_eq!(image.dimensions(), (2, 2));
            assert_eq!(image.get_pixel(0, 0).0, [if path == PSD { 21 } else { 73 }, 50, 100, 200]);
        }
    }
    for path in ["single.psd", "art/source/.git/private.psd", "art/source/hidden.txt", "art/source/fake.png", "art/source/blocked/ignored.psd", "art/source/escape/painting.psd", "art/source/bypass.psd"] {
        app.denied(&format!("/api/file?path={path}")).await;
    }
    for endpoint in ["text", "structure", "git/blob", "preview"] { app.denied(&format!("/api/{endpoint}?path={PSD}")).await; }
    let repo = Repo::scan(root.clone(), Settings::load(&root, None).unwrap()).unwrap();
    assert!(repo.disk(PSD).is_err() && repo.open(PSD).is_err());
    assert!(repo.open_media(PSD).is_ok());
    let patch = app.call("PATCH", &format!("/api/catalog/asset?path={PSD}"), json!({"status":"approved", "tags":["original"]}), 200).await;
    assert_eq!(patch["item"]["sha256"], hex::encode(Sha256::digest(&psd)));
    app.call("POST", "/api/assets/move", json!({"paths":[PSD], "category":"drawings"}), 200).await;
    assert_eq!(app.get("/api/assets?category=drawings").await["items"][0]["path"], PSD);
    let set = app.call("POST", "/api/sets", json!({"title":"Pair", "paths":[PSD, "local.png"]}), 201).await;
    assert_eq!(set["item"]["items"].as_array().unwrap().len(), 2);
    assert_eq!(set["item"]["missing"], json!([]));
    let revision = set["revision"].as_str().unwrap();
    let rename = send(app.0, "POST", "/api/assets/rename", &format!("If-Match: {revision}\r\n"), &json!({"path":PSD, "name":"new"}).to_string()).await;
    assert_eq!(rename.status, 400);
    app.call("PATCH", &format!("/api/catalog/asset?path={PSD}"), json!({"cleanup":"to_clean", "allow_protected":true}), 400).await;
    app.call("POST", "/api/cleanup/discard", json!({"paths":["local.png", PSD]}), 400).await;
    assert!(root.join("local.png").is_file());
    assert_eq!(fs::read(target.join("painting.psd")).unwrap(), psd);
    assert!(!target.join("new.psd").exists());
    let catalog = fs::read_to_string(root.join(".repograph/catalog.json")).unwrap();
    assert!(!catalog.contains(target.to_str().unwrap()));
    drop(app);
    let other_project = home.join("different-project");
    project(&other_project, &target);
    let isolated = Server::open(&other_project, false).await;
    isolated.denied(&format!("/api/file?path={PSD}")).await;
    drop(isolated);
    let app = Server::open(&root, true).await;
    assert_eq!(app.get(&format!("/api/asset?path={PSD}")).await["status"], "approved");
    let set_id = set["item"]["id"].as_str().unwrap();
    assert_eq!(app.get(&format!("/api/set?id={set_id}")).await["items"].as_array().unwrap().len(), 2);
    app.choose(&target, false).await;
    assert!(repo.open_media(PSD).is_err() && repo.live_hash(PSD).is_err());
    app.denied(&format!("/api/thumb?path={PSD}&w=320")).await;
    assert_eq!(app.get("/api/assets").await["total"], 1);
    app.choose(&target, true).await;
    let nested = target.join("nested");
    fs::rename(&nested, target.join("old")).unwrap();
    symlink(&other, &nested).unwrap();
    fs::write(other.join("large.PSB"), photoshop(2, 32)).unwrap();
    app.denied("/api/thumb?path=art/source/nested/large.PSB&full=1").await;
    fs::remove_file(root.join(ALIAS)).unwrap();
    symlink(&other, root.join(ALIAS)).unwrap();
    for endpoint in ["file", "asset", "thumb"] { app.denied(&format!("/api/{endpoint}?path={PSD}")).await; }
    assert!(repo.set_linked_media(ALIAS, &target, true).is_err());
    drop(app);
    let retargeted = Server::open(&root, false).await;
    assert_eq!(retargeted.get("/api/meta").await["linked_media"], json!([{"path":ALIAS,"target":other,"enabled":false}]));
    retargeted.denied(&format!("/api/file?path={PSD}")).await;
    retargeted.choose(&other, true).await;
    let reply = retargeted.raw(&format!("/api/thumb?path={PSD}&w=320")).await;
    assert_eq!(image::load_from_memory(&reply.body).unwrap().to_rgba8().get_pixel(0, 0).0[0], 244);
}
