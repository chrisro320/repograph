#![cfg(target_os = "linux")]

use repograph_core::plugins::{Point, Registry};
use repograph_server::runtime::{self, Prepared};
use serde_json::Value;
use std::{fs::{self, File}, os::unix::fs::PermissionsExt, path::{Path, PathBuf}, process::{Command, Stdio}, thread, time::{Duration, Instant}};

struct Setup { repo: PathBuf, registry: Registry }
impl Setup {
    fn isolated(test: &str) -> Option<Self> {
        if std::env::var("REPOGRAPH_RUNTIME_CASE").ok().as_deref() != Some(test) {
            let temp = tempfile::tempdir().unwrap();
            assert!(Command::new(std::env::current_exe().unwrap()).args(["--exact", test, "--nocapture"]).env("REPOGRAPH_RUNTIME_CASE", test).env("HOME", temp.path()).env("XDG_DATA_HOME", temp.path().join("data")).env("XDG_CACHE_HOME", temp.path().join("cache")).status().unwrap().success());
            return None;
        }
        let repo = PathBuf::from(std::env::var_os("HOME").unwrap()).join("repo");
        fs::create_dir(&repo).unwrap();
        let registry = Registry::for_project(&repo).unwrap();
        Some(Self { repo, registry })
    }
    fn install(&self, dir: &Path) -> (String, String) {
        let id = self.registry.install(&dir.canonicalize().unwrap()).unwrap();
        let revision = self.registry.list(&[]).unwrap().0.into_iter().find(|p| p.id == id).unwrap().revision;
        (id, revision)
    }
    fn enable(&self, dir: &Path) {
        let (id, revision) = self.install(dir);
        self.registry.enable(&id, true, &revision).unwrap();
    }
    fn cmd(&self, args: &[&str]) -> Command {
        let mut c = Command::new(env!("CARGO_BIN_EXE_repograph")); c.env("REPOGRAPH_LANG", "zh-TW").env_remove("LC_ALL").env_remove("LC_MESSAGES").env_remove("LANG").args(args).arg("--repo").arg(&self.repo).arg("--json"); c
    }
    fn call(&self, args: &[&str], code: i32) -> Value {
        let out = self.cmd(args).output().unwrap();
        assert_eq!(out.status.code(), Some(code), "{args:?} {} {}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
        serde_json::from_slice(&out.stdout).unwrap()
    }
    fn custom(&self, script: &str, caps: &str, timeout: u64) {
        let dir = self.repo.parent().unwrap().join("package");
        fs::create_dir_all(&dir).unwrap();
        let base = fs::read_to_string(reference("ref-inspector-py").join("plugin.toml")).unwrap();
        fs::write(dir.join("plugin.toml"), format!("{caps}\n{}", base.replace("ref-inspector-py", "test-plugin").replace("15000", &timeout.to_string()))).unwrap();
        let file = dir.join("worker.py");
        fs::write(&file, format!("#!/usr/bin/env python3\n{script}")).unwrap(); fs::set_permissions(file, fs::Permissions::from_mode(0o700)).unwrap(); self.enable(&dir);
    }
}
fn reference(id: &str) -> PathBuf { Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs/architecture/reference-plugins").join(id) }

#[test]
fn reference_inspection_and_transaction() {
    let Some(s) = Setup::isolated("reference_inspection_and_transaction") else { return };
    let path = s.repo.join("words.csv"); let original = b"key,zh\r\nhello,\r\n"; fs::write(&path, original).unwrap();
    let (id, revision) = s.install(&reference("ref-inspector-py"));
    s.call(&["extract", &id, "words.csv"], 3); s.registry.enable(&id, true, &revision).unwrap();
    let result = s.call(&["extract", &id], 0); assert_eq!(result["items"][0]["facets"]["empty_cells"], 1);
    let result = s.call(&["check", &id, "words.csv"], 6); assert_eq!(result["findings"][0]["line"], 2);
    s.enable(&reference("ref-action-node"));
    let action = ["action", "ref-action-node", "words.csv"];
    s.call(&[action.as_slice(), &["--read-only"]].concat(), 3);
    let plan = s.call(&[action.as_slice(), &["--dry-run", "--read-only"]].concat(), 0);
    assert!(plan["batch_id"].is_null()); assert_eq!(plan["operations"][0]["staged_file"], "words.csv");
    assert_eq!(fs::read(&path).unwrap(), original); assert!(!s.repo.join(".repograph").exists());
    let committed = s.call(&action, 0); let id = committed["batch_id"].as_str().unwrap();
    let changed = fs::read(&path).unwrap(); assert_eq!(changed, b"key,zh\nhello,TODO_ZH_TW\n");
    s.call(&["check", "ref-inspector-py", "words.csv"], 0);
    s.call(&["tx", "undo", id, "--read-only"], 3);
    fs::write(&path, b"updated externally").unwrap(); s.call(&["tx", "undo", id], 4);
    assert_eq!(fs::read(&path).unwrap(), b"updated externally");
    fs::write(&path, changed).unwrap(); s.call(&["tx", "undo", id], 0);
    assert_eq!(fs::read(path).unwrap(), original);
}

#[test]
fn action_preserves_nested_names() {
    let Some(s) = Setup::isolated("action_preserves_nested_names") else { return };
    s.enable(&reference("ref-action-node"));
    for dir in ["a", "b"] { fs::create_dir(s.repo.join(dir)).unwrap(); fs::write(s.repo.join(dir).join("words.csv"), format!("key,zh\n{dir},")).unwrap(); }
    s.call(&["action", "ref-action-node", "a/words.csv", "b/words.csv"], 0);
    for dir in ["a", "b"] { assert_eq!(fs::read_to_string(s.repo.join(dir).join("words.csv")).unwrap(), format!("key,zh\n{dir},TODO_ZH_TW")); }
}

#[test]
fn action_worker_rejects_required_capability() {
    let Some(s) = Setup::isolated("action_worker_rejects_required_capability") else { return };
    let src = reference("ref-action-node");
    let dir = s.repo.parent().unwrap().join("package");
    fs::create_dir(&dir).unwrap();
    fs::copy(src.join("worker.mjs"), dir.join("worker.mjs")).unwrap();
    let manifest = fs::read_to_string(src.join("plugin.toml")).unwrap();
    fs::write(dir.join("plugin.toml"), format!("required_capabilities=['worktree_file']\n{manifest}")).unwrap();
    s.enable(&dir);
    fs::write(s.repo.join("words.csv"), "key,zh\nhello,").unwrap();
    let result = s.call(&["action", "ref-action-node", "words.csv"], 2);
    assert!(result["error"]["message"].as_str().unwrap().contains("不支援握手所需"));
}

const WORKER: &str = r#"import json,sys,os,time,fcntl
for request in sys.stdin:
    req=json.loads(request)
    mode=open('input.csv').read()
    if req['method']=='handshake':
        result={'protocol_version':1,'capabilities':[],'ignored_optional_capabilities':[]}
    elif mode=='malformed':
        print('{',flush=True)
        continue
    elif mode=='crash':
        sys.exit(1)
    elif mode=='fork':
        if os.fork()==0:
            if os.fork()!=0: os._exit(0)
            os.setsid()
            held=open('input.csv')
            fcntl.flock(held,fcntl.LOCK_EX)
            time.sleep(30)
            os._exit(0)
        time.sleep(30)
    else:
        assert req['params']['source']=={'kind':'worktree_file'}
        result={'findings':[]}
    print(json.dumps({'id':req['id'],'ok':True,'result':result}),flush=True)
"#;
#[test]
fn failures_share_breaker_across_processes() {
    let Some(s) = Setup::isolated("failures_share_breaker_across_processes") else { return };
    let file = s.repo.join("input.csv"); fs::write(&file, "malformed").unwrap();
    let cmd = ["check", "test-plugin", "input.csv"];
    s.custom(WORKER, "required_capabilities=['unavailable']", 15000);
    assert!(s.call(&cmd, 2)["error"]["message"].as_str().unwrap().contains("unavailable"));
    s.custom(WORKER, "required_capabilities=['worktree_file']", 15000);
    assert!(s.call(&cmd, 2)["error"]["message"].as_str().unwrap().contains("必要能力"));
    s.custom(WORKER, "optional_capabilities=['worktree_file','future']", 15000);
    s.call(&cmd, 5); fs::write(&file, "crash").unwrap(); s.call(&cmd, 5); fs::write(&file, "ok").unwrap();
    assert_eq!(s.call(&cmd, 0)["ignored_optional_capabilities"], serde_json::json!(["future","worktree_file"]));
    fs::write(&file, "crash").unwrap(); for _ in 0..3 { s.call(&cmd, 5); }
    fs::write(&file, "ok").unwrap(); assert!(s.call(&cmd, 5)["error"]["message"].as_str().unwrap().contains("60"));
    Prepared::resolve(&s.repo, "test-plugin", Point::Check, &runtime::capabilities()).unwrap().reset_breaker().unwrap(); s.call(&cmd, 0);
}
#[test]
fn timeout_reaps_detached_grandchild() {
    let Some(s) = Setup::isolated("timeout_reaps_detached_grandchild") else { return };
    let file = s.repo.join("input.csv"); fs::write(&file, "fork").unwrap();
    s.custom(WORKER, "", 1500);
    let mut cmd = s.cmd(&["check", "test-plugin", "input.csv"]); let child = cmd.stdout(Stdio::piped()).spawn().unwrap();
    let file = File::open(file).unwrap(); let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        match file.try_lock() { Err(std::fs::TryLockError::WouldBlock) => break, Ok(()) => file.unlock().unwrap(), Err(e) => panic!("{e}") }
        assert!(Instant::now() < deadline, "grandchild never acquired file lock"); thread::sleep(Duration::from_millis(10));
    }
    let out = child.wait_with_output().unwrap(); assert_eq!(out.status.code(), Some(5)); assert!(String::from_utf8_lossy(&out.stdout).contains("時限"));
    let deadline = Instant::now() + Duration::from_secs(1);
    while file.try_lock().is_err() { assert!(Instant::now() < deadline, "grandchild still holds lock"); thread::sleep(Duration::from_millis(10)); }
}

#[test]
fn cancellation_and_drop_release_grandchild_lock() {
    let Some(s) = Setup::isolated("cancellation_and_drop_release_grandchild_lock") else { return };
    let marker = s.repo.join("input.csv");
    fs::write(&marker, "fork").unwrap();
    s.custom(WORKER, "", 15000);
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    rt.block_on(async {
        for abort in [false, true] {
            let prepared = Prepared::resolve(&s.repo, "test-plugin", Point::Check, &runtime::capabilities()).unwrap();
            let cancel = runtime::CancellationToken::new();
            let token = cancel.clone();
            let task = tokio::spawn(async move {
                prepared.run("run_checks", vec![serde_json::json!({"scope_paths":["input.csv"]})], token, |v, _| Ok(v)).await
            });
            let file = File::open(&marker).unwrap();
            let deadline = Instant::now() + Duration::from_secs(3);
            loop {
                match file.try_lock() {
                    Err(std::fs::TryLockError::WouldBlock) => break,
                    Ok(()) => file.unlock().unwrap(),
                    Err(e) => panic!("{e}"),
                }
                assert!(Instant::now() < deadline, "grandchild did not start");
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            if abort { task.abort(); assert!(task.await.is_err()); }
            else { cancel.cancel(); assert_eq!(runtime::exit_code(&task.await.unwrap().err().unwrap()), 3); }
            let deadline = Instant::now() + Duration::from_secs(1);
            while file.try_lock().is_err() {
                assert!(Instant::now() < deadline, "grandchild still holds lock");
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        }
    });
}

const EMPTY_ITEMS_WORKER: &str = r#"import json,sys
for request in sys.stdin:
    req=json.loads(request)
    if req['method']=='handshake':
        result={'protocol_version':1,'capabilities':[],'ignored_optional_capabilities':[]}
    else:
        result={'items':[]}
    print(json.dumps({'id':req['id'],'ok':True,'result':result}),flush=True)
"#;
#[test]
fn extractor_accepts_empty_items() {
    let Some(s) = Setup::isolated("extractor_accepts_empty_items") else { return };
    fs::write(s.repo.join("input.csv"), "key,zh\nhello,\n").unwrap();
    s.custom(EMPTY_ITEMS_WORKER, "", 15000);
    assert_eq!(s.call(&["extract", "test-plugin", "input.csv"], 0)["items"], serde_json::json!([]));
}

#[test]
fn offline_extractor_cache_protects_cleanup_without_starting_workers() {
    let Some(s) = Setup::isolated("offline_extractor_cache_protects_cleanup_without_starting_workers") else { return };
    let (id, revision) = s.install(&reference("ref-inspector-py"));
    s.registry.enable(&id, true, &revision).unwrap();
    fs::create_dir(s.repo.join("lab")).unwrap();
    fs::write(s.repo.join("repograph.toml"), "[zones.lab]\npaths=['lab']\nrole='experiment'\n").unwrap();
    let target = "lab/tile.png";
    fs::write(s.repo.join(target), "image").unwrap();
    fs::write(s.repo.join("table.csv"), "alpha").unwrap();
    let cfg = repograph_core::config::Settings::load(&s.repo, None).unwrap();
    let repo = repograph_core::scan::Repo::scan(s.repo.clone(), cfg).unwrap();
    let hash = repo.hash(repo.file("table.csv").unwrap()).unwrap();
    let cache = repograph_core::thumbs::cache::location(&s.repo).unwrap();
    let cache = repograph_core::refs::extracted::cache_dir(&cache, &id, &revision).join("table.csv");
    fs::create_dir_all(&cache).unwrap();
    fs::write(cache.join(format!("{hash}.json")), serde_json::json!({"facets":{}, "refs":[
        {"target":target, "kind":"image","line":7},{"target":"absent.png","kind":"image"}
    ]}).to_string()).unwrap();
    let catalog = s.repo.parent().unwrap().join("catalog.json");
    let mut basket = repograph_core::api::CatalogFile::default();
    basket.assets.entry(target.into()).or_default().cleanup = Some(repograph_core::api::Cleanup::ToClean);
    fs::write(&catalog, serde_json::to_vec(&basket).unwrap()).unwrap();
    let run = |args: &[&str]| -> Value {
        let output = Command::new(env!("CARGO_BIN_EXE_repograph")).env("REPOGRAPH_LANG", "zh-TW").env_remove("LC_ALL").env_remove("LC_MESSAGES").env_remove("LANG").args(args).arg("--json")
            .arg("--catalog").arg(&catalog).current_dir(&s.repo).output().unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        serde_json::from_slice(&output.stdout).unwrap()
    };
    let refs = || run(&["refs", target]);
    assert_eq!(refs()["inbound"][0]["origin"]["revision"], revision);
    let health = run(&["hygiene"]);
    assert!(health["broken"].as_array().unwrap().iter().any(|r| r["target"] == "absent.png"));
    assert!(!health["orphans"].as_array().unwrap().iter().any(|r| r["path"] == target));
    assert_eq!(run(&["cleanup","plan"])["items"][0]["reasons"], serde_json::json!(["used"]));
    assert!(run(&["cleanup","apply","--yes"])["batch"].is_null());
    assert!(s.repo.join(target).is_file());
    fs::write(s.repo.join("table.csv"), "beta").unwrap();
    assert_eq!(refs()["inbound"], serde_json::json!([]));
    assert_eq!(fs::read_dir(&cache).unwrap().count(), 1);
    fs::write(s.repo.join("table.csv"), "alpha").unwrap();
    s.registry.enable(&id, false, &revision).unwrap();
    assert_eq!(refs()["inbound"], serde_json::json!([]));
    s.registry.enable(&id, true, &revision).unwrap();
    s.install(&reference("ref-inspector-py"));
    assert_eq!(refs()["inbound"], serde_json::json!([]));
}
