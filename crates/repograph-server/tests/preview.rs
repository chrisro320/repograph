mod common;
#[path = "common/preview_swaps.rs"]
mod writes;

use common::{Reply, send};
use serde_json::{Value, json};
use std::{
    fs,
    io::Cursor,
    net::SocketAddr,
    os::unix::fs::{PermissionsExt, symlink},
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};
use tokio::{net::TcpListener, task::JoinHandle};

const RUNNER: &str = r#"#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const mode = fs.readFileSync(path.join(__dirname, 'mode'), 'utf8');
const emit = (event) => process.stdout.write(JSON.stringify(event) + '\n');
if (process.cwd() !== '/') process.exit(2);
if (process.argv[2] === 'describe') {
  if (mode === 'broken') process.exit(3);
  if (mode === 'timeout') {
    setInterval(() => {}, 1000);
  } else {
    emit({ protocol: 1, label: '測試預覽器', root_marker: 'app.marker',
      scene_extensions: ['scene'], target_extensions: ['.img'], keep: ['cache'],
      requirements: [{ id: 'fixture', label: '測試元件', ok: mode !== 'missing',
        fix: mode === 'missing' ? '請安裝測試元件。' : null }], width: 2, height: 2,
      future_description_field: true });
  }
} else if (process.argv[2] === 'scenes') {
  const [, , , root, target] = process.argv;
  if (root !== path.join(__dirname, 'repo', 'demo') || !fs.existsSync(path.join(root, target))) process.exit(8);
  process.stderr.write('preview scenes fixture\n');
  fs.appendFileSync(path.join(__dirname, 'scene-targets'), `${target}\n`);
  emit({ scenes: mode !== 'unused' && target === 'target.img' ? [
    'sub/z.SCENE', 'main.scene', 'sub/./z.SCENE', 'missing.scene', 'other.txt',
    '../outside.scene', 'escape.scene', 'dir.scene'
  ] : [] });
} else if (process.argv[2] === 'session') {
  const child = spawn('sleep', ['60'], { stdio: 'ignore' });
  fs.writeFileSync(path.join(__dirname, 'pids'), `${process.pid} ${child.pid}`);
  process.stderr.write('preview session fixture\n');
  let frames, workspace, latest, late;
  const ready = (trial) => {
    const dir = path.join(frames, String(trial));
    fs.mkdirSync(dir, { recursive: true });
    for (const name of ['still', 'live']) {
      fs.copyFileSync(path.join(__dirname, 'image.jpg'), path.join(dir, name + '.jpg'));
    }
    emit({ trial, state: 'ready', future_event_field: true });
  };
  require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
    const message = JSON.parse(line);
    if (message.op === 'open') {
      frames = message.frames;
      workspace = message.workspace;
      if (!fs.existsSync(path.join(workspace, message.scene)) || fs.readdirSync(frames).length) process.exit(4);
    } else if (message.op === 'show') {
      const { trial, changed } = message;
      if (trial === 0 && changed.length) process.exit(5);
      latest = changed[0] ? fs.readFileSync(path.join(workspace, changed[0]), 'utf8') : 'original';
      fs.writeFileSync(path.join(__dirname, `shown-${trial}`), latest);
      emit({ trial, state: 'loading' });
      if (latest === 'delay') {
        late = trial;
      } else if (latest === 'fail') {
        emit({ trial, state: 'failed', message: '無法讀取候選檔。' });
        if (late !== undefined) {
          ready(late);
          late = undefined;
        }
      } else if (latest === 'crash') {
        process.exit(7);
      } else {
        ready(trial);
      }
    } else if (message.op === 'close') {
      fs.appendFileSync(path.join(__dirname, 'closes'), 'close\n');
      process.exit(0);
    }
  });
} else {
  process.exit(1);
}
"#;

struct Server {
    addr: SocketAddr,
    task: JoinHandle<std::io::Result<()>>,
}

impl Drop for Server {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl Server {
    async fn start(repo: &Path, read_only: bool) -> Self {
        Self::with_catalog(repo, read_only, None).await
    }

    async fn with_catalog(repo: &Path, read_only: bool, catalog: Option<&Path>) -> Self {
        let socket = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = socket.local_addr().unwrap();
        let router = repograph_server::router(repo.into(), None, catalog, addr.port(), read_only, None).unwrap();
        Self { addr, task: tokio::spawn(repograph_server::listen(socket, router)) }
    }

    async fn request(&self, method: &str, path: &str, body: Value) -> Reply {
        tokio::time::timeout(Duration::from_secs(3), send(self.addr, method, path, "", &body.to_string())).await.unwrap()
    }

    async fn call(&self, method: &str, path: &str, body: Value, status: u16) -> Value {
        let reply = self.request(method, path, body).await;
        assert_eq!(reply.status, status, "{method} {path}: {}", String::from_utf8_lossy(&reply.body));
        reply.json()
    }

    async fn status(&self) -> Value {
        self.call("GET", "/api/preview", Value::Null, 200).await
    }

    async fn open(&self, status: u16) -> Value {
        self.call("POST", "/api/preview/session", json!({ "previewer": "fixture", "scene": "demo/main.scene" }), status).await
    }

    async fn trial(&self, candidate: &str, target: &str, status: u16) -> Value {
        self.call("POST", "/api/preview/trial", json!({ "target": format!("demo/{target}"), "candidate": format!("demo/{candidate}") }), status).await
    }

    async fn wait_for(&self, mut value: Value, state: &str) -> Value {
        loop {
            if value["current"]["state"] == state || state == "fatal" && value["fatal"].is_string() {
                return value;
            }
            assert!(value["fatal"].is_null(), "{value}");
            let after = value["version"].as_u64().unwrap();
            value = self.call("GET", &format!("/api/preview/session?after={after}"), Value::Null, 200).await;
            assert!(value["version"].as_u64().unwrap() > after);
        }
    }
}

struct Fixture {
    base: PathBuf,
    registry: PathBuf,
    runner: PathBuf,
    repo: PathBuf,
}

impl Fixture {
    fn new(base: PathBuf) -> Self {
        let registry = base.join("home/.config/repograph/tools.toml");
        fs::create_dir_all(registry.parent().unwrap()).unwrap();
        let runner = base.join("previewer");
        fs::write(&runner, RUNNER).unwrap();
        fs::set_permissions(&runner, fs::Permissions::from_mode(0o700)).unwrap();
        let mut jpeg = Cursor::new(Vec::new());
        image::RgbImage::from_pixel(2, 2, image::Rgb([20, 100, 210])).write_to(&mut jpeg, image::ImageFormat::Jpeg).unwrap();
        fs::write(base.join("image.jpg"), jpeg.into_inner()).unwrap();
        let repo = base.join("repo");
        fs::create_dir_all(repo.join("demo")).unwrap();
        for (name, bytes) in [
            ("main.scene", "scene"), ("other.txt", "unrelated"), ("app.marker", "marker"),
            ("target.img", "initial"), ("other.img", "different target"), ("a.img", "delay"),
            ("b.IMG", "candidate B"), ("c.img", "candidate C"), ("copy.img", "candidate C"),
            ("fail.img", "fail"), ("crash.img", "crash"),
        ] {
            fs::write(repo.join("demo").join(name), bytes).unwrap();
        }
        symlink(base.join("image.jpg"), repo.join("demo/escape.img")).unwrap();
        let fixture = Self { base, registry, runner, repo };
        fixture.mode("ok");
        fixture
    }

    fn mode(&self, mode: &str) {
        fs::write(self.base.join("mode"), mode).unwrap();
    }

    fn register(&self, more: &str) {
        fs::write(&self.registry, format!("[tools.judge]\npath = '/bin/true'\n[previewers.fixture]\npath = {:?}\n{more}", &self.runner)).unwrap();
    }


    async fn serve(&self, read_only: bool) -> Server {
        self.register("");
        let server = Server::start(&self.repo, read_only).await;
        enable(&server).await;
        server
    }
    fn pids(&self) -> Vec<u32> {
        fs::read_to_string(self.base.join("pids")).unwrap().split_whitespace().map(|pid| pid.parse().unwrap()).collect()
    }

    async fn assert_gone(&self, pids: &[u32]) {
        tokio::time::timeout(Duration::from_secs(2), async {
            while pids.iter().any(|pid| {
                fs::read_to_string(format!("/proc/{pid}/stat")).is_ok_and(|value| {
                    value.rsplit_once(") ").is_some_and(|(_, tail)| !matches!(tail.as_bytes()[0], b'Z' | b'X'))
                })
            }) {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        }).await.unwrap();
    }
}

fn isolated(name: &str, scenario: impl AsyncFnOnce(Fixture)) {
    const CHILD: &str = "REPOGRAPH_RUNNING_PREVIEW_TEST";
    if let Some(base) = std::env::var_os(CHILD) {
        tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(scenario(Fixture::new(base.into())));
        return;
    }
    let temp = tempfile::tempdir().unwrap();
    let status = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", name, "--nocapture"])
        .env(CHILD, temp.path())
        .env("HOME", temp.path().join("home"))
        .env("XDG_CONFIG_HOME", temp.path().join("config"))
        .env("XDG_CACHE_HOME", temp.path().join("cache"))
        .status().unwrap();
    assert!(status.success());
}

async fn enable(server: &Server) {
    assert_eq!(server.call("PUT", "/api/preview/enabled", json!({ "previewer": "fixture", "enabled": true }), 200).await["previewers"][0]["enabled"], true);
}

#[test]
fn preview_registry_and_read_only_enable() {
    isolated("preview_registry_and_read_only_enable", registry_and_enable);
}

async fn registry_and_enable(f: Fixture) {
    let server = Server::start(&f.repo, true).await;
    assert_eq!(server.status().await["previewers"], json!([]));
    assert_eq!(server.open(503).await["error"]["code"], "unavailable");
    for bad in ["[previewers.'bad.id']\npath = '/bin/true'\n", "[previewers.bad]\npath = 'relative'\n", "[previewers.bad]\npath = '/bin/true'\ntimeout_ms = 99\n"] {
        f.register(bad);
        assert!(server.call("GET", "/api/preview", Value::Null, 500).await["error"]["message"].as_str().unwrap().contains("[previewers.名稱]"));
    }
    f.register("timeout_ms = 100\n");
    f.mode("timeout");
    assert!(server.status().await["previewers"][0]["error"].as_str().unwrap().contains("timeout_ms"));
    f.register("");
    f.mode("broken");
    let broken = server.status().await;
    assert!(broken["previewers"][0]["description"].is_null());
    assert!(broken["previewers"][0]["error"].is_string());
    f.mode("ok");
    assert_eq!(server.call("GET", "/api/tools", Value::Null, 200).await["tools"], json!(["judge"]));
    assert_eq!(server.status().await["previewers"][0]["enabled"], false);
    assert_eq!(server.open(503).await["error"]["code"], "unavailable");
    enable(&server).await;
    let enabled: Value = serde_json::from_slice(&fs::read(f.base.join("config/repograph/previewers.json")).unwrap()).unwrap();
    assert_eq!(enabled, json!({ "version": 1, "enabled": { (f.repo.canonicalize().unwrap().to_str().unwrap()): ["fixture"] } }));
    f.mode("missing");
    assert!(server.open(503).await["error"]["message"].as_str().unwrap().contains("請安裝測試元件。"));
    f.mode("ok");
    assert_eq!(server.call("POST", "/api/preview/session", json!({ "previewer": "fixture", "scene": "demo/other.txt" }), 400).await["error"]["code"], "bad_request");
    assert_eq!(server.call("PUT", "/api/preview/enabled", json!({ "previewer": "fixture", "enabled": false }), 200).await["previewers"][0]["enabled"], false);
    assert_eq!(server.open(503).await["error"]["code"], "unavailable");
}

#[test]
fn preview_looks_up_scenes_in_read_only_projects() {
    isolated("preview_looks_up_scenes_in_read_only_projects", lookup_scenes);
}

async fn lookup_scenes(f: Fixture) {
    fs::create_dir(f.repo.join("demo/sub")).unwrap();
    fs::write(f.repo.join("demo/sub/z.SCENE"), "scene").unwrap();
    fs::create_dir(f.repo.join("demo/dir.scene")).unwrap();
    fs::write(f.repo.join("outside.img"), "outside the project").unwrap();
    fs::write(f.repo.join("outside.scene"), "outside the project").unwrap();
    symlink("../outside.scene", f.repo.join("demo/escape.scene")).unwrap();
    let server = Server::start(&f.repo, true).await;
    let lookup = "/api/preview/scenes?path=demo/target.img";
    assert_eq!(server.call("GET", lookup, Value::Null, 503).await["error"]["code"], "unavailable");
    f.register("");
    assert_eq!(server.call("GET", lookup, Value::Null, 503).await["error"]["code"], "unavailable");
    enable(&server).await;
    f.mode("missing");
    let missing = server.call("GET", lookup, Value::Null, 503).await;
    assert!(missing["error"]["message"].as_str().unwrap().contains("請安裝測試元件。"));
    f.mode("ok");
    assert_eq!(server.call("GET", lookup, Value::Null, 200).await, json!({
        "previewer": "fixture", "target": "demo/target.img",
        "using": ["demo/sub/z.SCENE", "demo/main.scene"],
    }));
    let unused = server.call("GET", "/api/preview/scenes?path=demo/other.img", Value::Null, 200).await;
    assert_eq!(unused, json!({ "previewer": "fixture", "target": "demo/other.img", "using": [] }));
    for query in ["outside.img", "demo/escape.img", "%2Foutside.img"] {
        let response = server.call("GET", &format!("/api/preview/scenes?path={query}"), Value::Null, 400).await;
        assert_eq!(response["error"], json!({ "code": "bad_request", "message": "這個檔案不在可預覽的專案裡" }));
    }
}

#[test]
fn preview_caches_scene_answers_until_the_next_scan_finishes() {
    isolated("preview_caches_scene_answers_until_the_next_scan_finishes", cache_scenes);
}

async fn cache_scenes(f: Fixture) {
    async fn scan_after(server: &Server, prior: u64) -> u64 {
        tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                let meta = server.call("GET", "/api/meta", Value::Null, 200).await;
                assert!(meta["scan"]["error"].is_null(), "{meta}");
                let version = meta["scan"]["version"].as_u64().unwrap();
                if version > prior {
                    return version;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        }).await.unwrap()
    }

    let server = f.serve(true).await;
    let initial_scan = scan_after(&server, 0).await;
    let lookup = "/api/preview/scenes?path=demo/target.img";
    let used = server.call("GET", lookup, Value::Null, 200).await;
    assert_eq!(used["using"], json!(["demo/main.scene"]));

    f.mode("broken");
    let same_path = "/api/preview/scenes?path=demo%2F.%2Ftarget.img";
    assert_eq!(server.call("GET", same_path, Value::Null, 200).await, used);
    let calls = f.base.join("scene-targets");
    assert_eq!(fs::read_to_string(&calls).unwrap(), "target.img\n");

    f.mode("unused");
    server.call("POST", "/api/rescan", json!({}), 200).await;
    scan_after(&server, initial_scan).await;
    let unused = server.call("GET", lookup, Value::Null, 200).await;
    assert_eq!(unused, json!({ "previewer": "fixture", "target": "demo/target.img", "using": [] }));
    assert_eq!(server.call("GET", lookup, Value::Null, 200).await, unused);
    assert_eq!(fs::read_to_string(calls).unwrap(), "target.img\ntarget.img\n");
}

#[test]
fn preview_ranks_candidates_and_searches_across_the_repo() {
    isolated("preview_ranks_candidates_and_searches_across_the_repo", lookup_candidates);
}

async fn lookup_candidates(f: Fixture) {
    for dir in ["lib", ".repograph", "demo/z-near", "a-remote/sub"] {
        fs::create_dir_all(f.repo.join(dir)).unwrap();
    }
    let pattern = image::RgbImage::from_fn(48, 48, |x, y| {
        if (x + 2 * y) % 17 < 8 { image::Rgb([190, 110, 12]) } else { image::Rgb([30, 20, 2]) }
    });
    for path in [
        "demo/Tower.png", "demo/tower-copy.png", "demo/bravo.png",
        "demo/z-near/a-view.png", "lib/a-view.png", "a-remote/sub/a-view.png",
    ] {
        pattern.save(f.repo.join(path)).unwrap();
    }
    for path in [
        "lib/tow.PNG", "lib/tower-next.png", "demo/alpha.png", "demo/zulu.png",
        "a-remote/sub/tower-far.png", "demo/z-near/tower-near.png", "tower-root.png",
        "lib/neutral.png", "lib/tower.jpg", ".repograph/tower-notes.png",
    ] {
        fs::write(f.repo.join(path), "no fingerprint").unwrap();
    }
    symlink("../demo/Tower.png", f.repo.join("lib/alias.png")).unwrap();
    let server = f.serve(true).await;
    let url = "/api/preview/candidates?target=demo/Tower.png";
    let result = tokio::time::timeout(Duration::from_secs(2), async {
        loop {
            let result = server.call("GET", url, Value::Null, 200).await;
            if result["files"].as_array().unwrap().contains(&json!("lib/a-view.png")) {
                break result;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }).await.unwrap();
    assert_eq!(result, json!({
        "target": "demo/Tower.png",
        "files": [
            "demo/tower-copy.png", "demo/z-near/tower-near.png", "tower-root.png",
            "lib/tow.PNG", "lib/tower-next.png", "a-remote/sub/tower-far.png",
            "demo/bravo.png", "demo/z-near/a-view.png", "lib/a-view.png", "a-remote/sub/a-view.png",
            "demo/alpha.png", "demo/zulu.png",
        ],
    }));
    let found = server.call("GET", &format!("{url}&q=LiB%2F"), Value::Null, 200).await;
    assert_eq!(found["files"], json!(["lib/a-view.png", "lib/neutral.png", "lib/tow.PNG", "lib/tower-next.png"]));
    let tower = server.call("GET", &format!("{url}&q=TOWER"), Value::Null, 200).await;
    assert_eq!(tower["files"], json!([
        "demo/tower-copy.png", "demo/z-near/tower-near.png", "tower-root.png",
        "lib/tower-next.png", "a-remote/sub/tower-far.png",
    ]));
    let all = server.call("GET", &format!("{url}&q="), Value::Null, 200).await;
    assert_eq!(all["files"], json!([
        "demo/alpha.png", "demo/bravo.png", "demo/tower-copy.png", "demo/zulu.png",
        "demo/z-near/a-view.png", "demo/z-near/tower-near.png", "tower-root.png",
        "lib/a-view.png", "lib/neutral.png", "lib/tow.PNG", "lib/tower-next.png",
        "a-remote/sub/a-view.png", "a-remote/sub/tower-far.png",
    ]));
}

#[test]
fn preview_read_only_trials_selection_and_delete() {
    isolated("preview_read_only_trials_selection_and_delete", trials_and_delete);
}

async fn trials_and_delete(f: Fixture) {
    let server = f.serve(true).await;
    let initial = server.wait_for(server.open(200).await, "ready").await;
    assert_eq!(initial["original"]["still_trial"], 0);
    assert_eq!(initial["read_only"], true);
    assert_eq!(initial["root"], "demo");
    let pids = f.pids();
    let frame = server.request("GET", "/api/preview/frame?trial=0&kind=still", Value::Null).await;
    assert_eq!(frame.status, 200);
    assert!(frame.headers.contains("\r\ncache-control: no-store"));
    assert!(frame.headers.contains("\r\ncontent-type: image/jpeg"));
    assert_eq!(image::load_from_memory(&frame.body).unwrap().width(), 2);
    assert_eq!(server.request("GET", "/api/preview/frame?trial=18&kind=live", Value::Null).await.status, 404);
    fs::write(f.repo.join("demo/target.img"), "real baseline").unwrap();
    for candidate in ["other.txt", "escape.img", "target.img"] {
        assert_eq!(server.trial(candidate, "target.img", 400).await["error"]["code"], "bad_request");
    }
    let a = server.trial("a.img", "target.img", 200).await;
    assert_eq!(a["current"]["key"], "A");
    assert_eq!(a["current"]["trial"], 1);
    assert!(a["original"]["sha256"].is_string());
    assert_eq!(server.trial("b.IMG", "other.img", 409).await["error"]["code"], "conflict");
    let b = server.wait_for(server.trial("b.IMG", "target.img", 200).await, "ready").await;
    assert_eq!(b["shown"]["key"], "B");
    assert_eq!(b["applicable"], false);
    let c = server.wait_for(server.trial("c.img", "target.img", 200).await, "ready").await;
    assert_eq!(c["shown"]["key"], "C");
    let reuse = server.wait_for(server.trial("copy.img", "target.img", 200).await, "ready").await;
    assert_eq!(reuse["shown"]["key"], "C");
    assert_eq!(reuse["candidates"][2]["path"], "demo/c.img");
    let failed = server.wait_for(server.trial("fail.img", "target.img", 200).await, "failed").await;
    assert_eq!(failed["shown"]["trial"], 4);
    assert_eq!(failed["current"]["message"], "無法讀取候選檔。");
    fs::write(f.repo.join("demo/b.IMG"), "new B").unwrap();
    let select = server.call("POST", "/api/preview/select", json!({ "key": "B" }), 200).await;
    let b = server.wait_for(select, "ready").await;
    assert_eq!(b["shown"]["trial"], 6);
    assert_eq!(b["candidates"][1]["still_trial"], 6);
    assert!(b["candidates"][0]["still_trial"].is_null());
    assert_eq!(fs::read(f.base.join("shown-6")).unwrap(), b"candidate B");
    let select = server.call("POST", "/api/preview/select", json!({ "key": "original" }), 200).await;
    let original = server.wait_for(select, "ready").await;
    assert_eq!(original["original"]["still_trial"], 7);
    assert_eq!(original["shown"]["key"], "original");
    assert_eq!(fs::read(f.base.join("shown-7")).unwrap(), b"real baseline");
    assert_eq!(fs::read(f.repo.join("demo/target.img")).unwrap(), b"real baseline");
    assert_eq!(server.call("DELETE", "/api/preview/session", Value::Null, 200).await["closed"], true);
    f.assert_gone(&pids).await;
    assert_eq!(fs::read(f.base.join("closes")).unwrap(), b"close\n");
    assert!(server.call("GET", "/api/preview/session", Value::Null, 200).await.is_null());
    assert_eq!(server.request("GET", "/api/preview/frame?trial=0&kind=still", Value::Null).await.status, 404);
}

#[test]
fn preview_app_drop_stops_process_group() {
    isolated("preview_app_drop_stops_process_group", app_drop);
}

async fn app_drop(f: Fixture) {
    let writable = f.serve(false).await;
    writable.wait_for(writable.open(200).await, "ready").await;
    let pids = f.pids();
    assert_eq!(writable.wait_for(writable.trial("c.img", "target.img", 200).await, "ready").await["applicable"], true);
    drop(writable);
    f.assert_gone(&pids).await;
}

#[test]
fn preview_idle_closes_process_group() {
    isolated("preview_idle_closes_process_group", idle);
}

async fn idle(f: Fixture) {
    let server = f.serve(true).await;
    let ready = server.wait_for(server.open(200).await, "ready").await;
    let idle = f.pids();
    tokio::time::pause();
    tokio::time::advance(Duration::from_secs(30)).await;
    tokio::time::resume();
    f.assert_gone(&idle).await;
    let after = ready["version"].as_u64().unwrap();
    assert!(server.call("GET", &format!("/api/preview/session?after={after}"), Value::Null, 200).await.is_null());
}

#[test]
fn preview_crash_reports_fatal_and_stops_process_group() {
    isolated("preview_crash_reports_fatal_and_stops_process_group", crash);
}

async fn crash(f: Fixture) {
    let server = f.serve(true).await;
    server.wait_for(server.open(200).await, "ready").await;
    let crash = f.pids();
    let out = server.trial("crash.img", "target.img", 200).await;
    let fatal = server.wait_for(out, "fatal").await;
    assert!(fatal["fatal"].as_str().unwrap().contains("已停止"));
    f.assert_gone(&crash).await;
    assert_eq!(server.call("DELETE", "/api/preview/session", Value::Null, 200).await["closed"], true);
}
