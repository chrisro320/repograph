#![cfg(target_os = "linux")]

use repograph_core::{config::Settings, plugins::{CapabilitySet, Point, Registry}, scan::{self, Repo}};
use repograph_server::runtime::{self, Outcome, Session, Sessions, TurnEvent, TurnImage};
use serde_json::json;
use std::{fs::{self, File}, os::unix::fs::PermissionsExt, path::PathBuf, process::Command, time::{Duration, Instant}};

const WORKER: &str = r#"#!/usr/bin/env python3
import json,sys,os,time,fcntl,hashlib,errno
project=sys.argv[1]
turn=None
session=None
conversation=''
def send(o): print(json.dumps(o),flush=True)
def ev(i,name,data): send({'id':i,'event':name,'data':data})
def staged(stage,rel,data):
    path=os.path.join(stage,rel)
    os.makedirs(os.path.dirname(path),exist_ok=True)
    open(path,'wb').write(data)
    return path
for line in sys.stdin:
    req=json.loads(line); i=req['id']; m=req['method']; p=req['params']
    if m=='handshake':
        send({'id':i,'ok':True,'result':{'protocol_version':1,'capabilities':['worktree_file','stage_write']}})
    elif m=='session_open':
        if os.path.exists(os.path.join(project,'fail-open')): sys.exit(1)
        session=p['session_dir']; conversation=p.get('conversation','')
        send({'id':i,'ok':True,'result':{}})
    elif m=='send_message':
        text=p['text']; stage=p['stage_dir']
        if text=='edit':
            ev(i,'status',{'text':'讀取 notes.txt'})
            ev(i,'text_delta',{'text':'id=%d'%i})
            ev(i,'text_delta',{'text':' 已修正'})
            ev(i,'evidence_links',{'links':[{'path':'notes.txt','line':1},{'path':'../escape'}]})
            data=open(os.path.join(project,'notes.txt'),'rb').read()
            send({'id':i,'ok':True,'result':{'summary':'修正錯字','operations':[
                {'op':'replace','target_path':'notes.txt','expected_from_sha':hashlib.sha256(data).hexdigest(),'staged_file':staged(stage,'notes.txt',data.replace(b'teh',b'the')),'sidecars':[],'derived_from':None},
                {'op':'create','target_path':'docs/new.md','expected_from_sha':None,'staged_file':staged(stage,'docs/new.md',b'# new\n'),'sidecars':[],'derived_from':None}]}})
        elif text=='probe':
            results=[]
            for target in [os.path.join(project,'intrude.txt'),os.path.join(os.environ['HOME'],'intrude.txt'),os.path.join(stage,'ok.txt'),os.path.join(session,'ok.txt'),os.path.join(os.environ['TMPDIR'],'ok.txt')]:
                try:
                    open(target,'w').write('x'); results.append('ok')
                except OSError as e:
                    results.append(errno.errorcode[e.errno])
            ev(i,'text_delta',{'text':' '.join(results)})
            send({'id':i,'ok':True,'result':{'operations':[]}})
        elif text.startswith('hang'):
            ev(i,'text_delta',{'text':'id=%d'%i}); turn=(i,text)
        elif text=='fork':
            if os.fork()==0:
                if os.fork()!=0: os._exit(0)
                os.setsid(); held=open(os.path.join(project,'lock.txt')); fcntl.flock(held,fcntl.LOCK_EX); time.sleep(60); os._exit(0)
            send({'id':i,'ok':True,'result':{'operations':[]}})
        elif text=='bad-event':
            ev(i,'surprise',{})
        elif text=='upstream':
            send({'id':i,'ok':False,'error':{'code':'upstream_unavailable','message':'請重新登入'}})
        elif text=='unsupported':
            send({'id':i,'ok':False,'error':{'code':'unsupported_input','message':'目前的模型看不到圖片。'}})
        elif text=='rewind':
            ev(i,'text_delta',{'text':'半句'}); ev(i,'text_rewind',{'length':0}); ev(i,'text_delta',{'text':'完整回答'})
            send({'id':i,'ok':True,'result':{'operations':[],'incomplete':True,'usage':{'input':10,'output':5,'cache_read':90,'cache_write':0}}})
        elif text=='images':
            shown=[]
            for img in p.get('images',[]):
                data=open(img['file'],'rb').read()
                shown.append('%s|%s|%d|%s'%(img['mime'],img['label'],len(data),os.path.dirname(os.path.dirname(img['file']))==os.path.dirname(stage)))
            ev(i,'text_delta',{'text':';'.join(shown+[conversation])})
            send({'id':i,'ok':True,'result':{'operations':[]}})
        elif text=='remember':
            memory=os.path.join(session,'memory.txt')
            count=int(open(memory).read()) + 1 if os.path.exists(memory) else 1
            open(memory,'w').write(str(count))
            ev(i,'text_delta',{'text':str(count)})
            send({'id':i,'ok':True,'result':{'operations':[]}})
        else:
            ev(i,'text_delta',{'text':'id=%d'%i}); send({'id':i,'ok':True,'result':{'operations':[]}})
    elif m=='cancel_turn':
        n,mode=turn; turn=None
        if mode=='hang-deaf': continue
        if mode=='hang-reverse':
            send({'id':n,'ok':False,'error':{'code':'cancelled'}}); send({'id':i,'ok':True,'result':{}})
        else:
            send({'id':i,'ok':True,'result':{}}); send({'id':n,'ok':False,'error':{'code':'cancelled'}})
    elif m=='session_close':
        send({'id':i,'ok':True,'result':{}}); sys.exit(0)
"#;

struct Env { home: PathBuf, repo: PathBuf }
impl Env {
    fn isolated(test: &str) -> Option<Self> {
        if std::env::var("REPOGRAPH_ASSISTANT_CASE").ok().as_deref() != Some(test) {
            let temp = tempfile::tempdir().unwrap();
            assert!(Command::new(std::env::current_exe().unwrap()).args(["--exact", test, "--nocapture"]).env("REPOGRAPH_ASSISTANT_CASE", test)
                .env("HOME", temp.path()).env("XDG_DATA_HOME", temp.path().join("data")).env("XDG_CACHE_HOME", temp.path().join("cache")).status().unwrap().success());
            return None;
        }
        let home = PathBuf::from(std::env::var_os("HOME").unwrap()).canonicalize().unwrap();
        let repo = home.join("repo");
        fs::create_dir(&repo).unwrap();
        let worker = home.join("worker.py");
        fs::write(&worker, WORKER).unwrap();
        fs::set_permissions(&worker, fs::Permissions::from_mode(0o700)).unwrap();
        Some(Self { home, repo })
    }
    fn register(&self, extra: &str) {
        let dir = self.home.join(".config/repograph");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("tools.toml"), format!("[tools.fake]\npath = {:?}\ntimeout_ms = 4000\n{extra}\n", self.home.join("worker.py"))).unwrap();
    }
    fn registry(&self) -> Registry { Registry::for_project(&self.repo).unwrap() }
    fn revision(&self) -> String { self.registry().assistants().unwrap().into_iter().find(|a| a.plugin == "fake").unwrap().revision }
    fn work(&self, topic: &str) -> PathBuf {
        let work = self.home.join("topics").join(topic).join("work");
        fs::create_dir_all(work.join("tmp")).unwrap();
        work
    }
    fn repo_index(&self) -> Repo {
        let root = scan::root(&self.repo).unwrap();
        let settings = Settings::load(&root, None).unwrap();
        Repo::scan(root, settings).unwrap()
    }
}

const ASSISTANT: &str = "points = [\"assistant\"]\nlabel = \"測試助理\"";

fn runtime() -> tokio::runtime::Runtime { tokio::runtime::Builder::new_multi_thread().enable_all().build().unwrap() }

async fn turn(session: &Session, text: &str) -> (Vec<TurnEvent>, anyhow::Result<Outcome>) {
    turn_with(session, text, Vec::new()).await
}

async fn turn_with(session: &Session, text: &str, images: Vec<TurnImage>) -> (Vec<TurnEvent>, anyhow::Result<Outcome>) {
    let (tx, mut rx) = tokio::sync::mpsc::channel(64);
    let outcome = session.send(text, json!({"version": 1}), images, tx).await;
    let mut events = Vec::new();
    while let Ok(event) = rx.try_recv() { events.push(event); }
    (events, outcome)
}

fn delta(events: &[TurnEvent]) -> String {
    events.iter().filter_map(|e| if let TurnEvent::Delta(t) = e { Some(t.as_str()) } else { None }).collect()
}

fn turn_id(text: &str) -> u64 { text.split_whitespace().next().and_then(|t| t.strip_prefix("id=")).unwrap().parse().unwrap() }

fn locked(path: &PathBuf) -> bool { matches!(File::open(path).unwrap().try_lock(), Err(std::fs::TryLockError::WouldBlock)) }

#[test]
fn assistant_streams_proposal_and_stays_read_only() {
    let Some(env) = Env::isolated("assistant_streams_proposal_and_stays_read_only") else { return };
    let notes = env.repo.join("notes.txt");
    fs::write(&notes, "teh cat\n").unwrap();
    env.register(ASSISTANT);
    runtime().block_on(async {
        let sessions = Sessions::new(&env.repo).unwrap();
        let session = sessions.open("fake", &env.revision(), false, "t1", env.work("t1")).await.unwrap();
        assert_eq!(session.label, "測試助理");
        let (events, outcome) = turn(&session, "edit").await;
        assert!(matches!(&events[0], TurnEvent::Status(s) if s == "讀取 notes.txt"));
        assert_eq!(delta(&events), "id=3 已修正");
        assert!(matches!(&events[3], TurnEvent::Evidence(links) if links.len() == 2 && links[0].line == Some(1)));
        let Ok(Outcome::Done { proposal: Some(proposal), incomplete: false }) = outcome else { panic!("expected a proposal") };
        let proposed = proposal.dir().to_owned();
        let grant = session.grant().unwrap();
        let staged = grant.adopt(&env.repo_index(), "測試助理的修改".into(), proposal, session.state()).unwrap();
        assert!(!proposed.exists());
        assert!(!staged.stage.path().starts_with(&proposed));
        assert_eq!(fs::read_to_string(staged.stage.path().join("notes.txt")).unwrap(), "the cat\n");
        let batch = grant.commit(&staged, &env.repo_index().settings, false).unwrap();
        assert_eq!(fs::read_to_string(&notes).unwrap(), "the cat\n");
        assert_eq!(fs::read_to_string(env.repo.join("docs/new.md")).unwrap(), "# new\n");
        runtime::undo(&env.repo, &batch, false).unwrap();
        assert_eq!(fs::read_to_string(&notes).unwrap(), "teh cat\n");
        assert!(!env.repo.join("docs/new.md").exists());

        let (_, outcome) = turn(&session, "edit").await;
        let Ok(Outcome::Done { proposal: Some(proposal), .. }) = outcome else { panic!("expected a proposal") };
        fs::write(&notes, "teh dog\n").unwrap();
        let stale = session.grant().unwrap().adopt(&env.repo_index(), "x".into(), proposal, session.state()).err().unwrap();
        assert_eq!(runtime::exit_code(&stale), 4);

        let (events, outcome) = turn(&session, "probe").await;
        assert!(matches!(outcome, Ok(Outcome::Done { proposal: None, .. })));
        assert_eq!(delta(&events), "EROFS EROFS ok ok ok");
        assert!(!env.repo.join("intrude.txt").exists() && !env.home.join("intrude.txt").exists());

        let failure = turn(&session, "upstream").await.1.err().unwrap();
        assert_eq!(failure.to_string(), "請重新登入");
        assert!(session.alive());
        assert!(turn(&session, "bad-event").await.1.is_err());
        assert!(!session.alive());
        assert!(sessions.get(&session.id).is_none());
    });
}

#[test]
fn assistant_cancel_accepts_either_reply_order() {
    let Some(env) = Env::isolated("assistant_cancel_accepts_either_reply_order") else { return };
    env.register(ASSISTANT);
    runtime().block_on(async {
        let sessions = Sessions::new(&env.repo).unwrap();
        let session = sessions.open("fake", &env.revision(), false, "t1", env.work("t1")).await.unwrap();
        let mut last = 2;
        for (mode, hang_up) in [("hang", false), ("hang-reverse", false), ("hang", true)] {
            let (tx, mut rx) = tokio::sync::mpsc::channel(8);
            let running = session.clone();
            let task = tokio::spawn(async move { running.send(mode, json!({}), Vec::new(), tx).await });
            let Some(TurnEvent::Delta(first)) = rx.recv().await else { panic!("no first delta") };
            let id = turn_id(&first);
            assert!(id > last, "ids must increase: {id} after {last}");
            last = id + 1;
            if hang_up { drop(rx); } else { session.cancel(); }
            assert!(matches!(task.await.unwrap(), Ok(Outcome::Cancelled)));
            assert!(session.alive());
            let (events, outcome) = turn(&session, "echo").await;
            assert!(matches!(outcome, Ok(Outcome::Done { proposal: None, .. })));
            let id = turn_id(&delta(&events));
            assert!(id > last);
            last = id;
        }
        let (tx, mut rx) = tokio::sync::mpsc::channel(8);
        let running = session.clone();
        let task = tokio::spawn(async move { running.send("hang-deaf", json!({}), Vec::new(), tx).await });
        rx.recv().await.unwrap();
        let started = Instant::now();
        session.cancel();
        assert!(matches!(task.await.unwrap(), Ok(Outcome::Cancelled)));
        assert!(started.elapsed() >= Duration::from_secs(2));
        assert!(!session.alive());
    });
}

#[test]
fn assistant_limits_idle_lease_and_breaker() {
    let Some(env) = Env::isolated("assistant_limits_idle_lease_and_breaker") else { return };
    env.register(ASSISTANT);
    let lock = env.repo.join("lock.txt");
    fs::write(&lock, "").unwrap();
    runtime().block_on(async {
        let sessions = Sessions::new(&env.repo).unwrap();
        let revision = env.revision();
        let first = sessions.open("fake", &revision, false, "t1", env.work("t1")).await.unwrap();
        let second = sessions.open("fake", &revision, false, "t2", env.work("t2")).await.unwrap();
        assert!(std::sync::Arc::ptr_eq(&first, &sessions.open("fake", &revision, false, "t1", env.work("t1")).await.unwrap()));
        let (mut hanging, mut listeners) = (Vec::new(), Vec::new());
        for session in [&first, &second] {
            let (tx, mut rx) = tokio::sync::mpsc::channel(8);
            let running = session.clone();
            hanging.push(tokio::spawn(async move { running.send("hang", json!({}), Vec::new(), tx).await }));
            rx.recv().await.unwrap();
            listeners.push(rx);
        }
        let busy = sessions.open("fake", &revision, false, "t3", env.work("t3")).await.err().unwrap();
        assert!(busy.to_string().contains("兩段對話"), "{busy}");
        for (session, task) in [&first, &second].into_iter().zip(hanging) {
            session.cancel();
            assert!(matches!(task.await.unwrap(), Ok(Outcome::Cancelled)));
        }
        drop(listeners);
        let third = sessions.open("fake", &revision, false, "t3", env.work("t3")).await.unwrap();
        assert!(!first.alive() && second.alive() && third.alive());
        assert_eq!(sessions.live(), 2);
        sessions.sweep(Instant::now() + Duration::from_secs(3600)).await;
        assert_eq!(sessions.live(), 0);
        assert!(!second.alive() && !third.alive());

        let leased = sessions.open("fake", &revision, false, "t4", env.work("t4")).await.unwrap();
        assert!(matches!(turn(&leased, "fork").await.1, Ok(Outcome::Done { proposal: None, .. })));
        let deadline = Instant::now() + Duration::from_secs(3);
        while !locked(&lock) { assert!(Instant::now() < deadline, "grandchild never locked"); tokio::time::sleep(Duration::from_millis(20)).await; }
        env.registry().enable("fake", false, &revision).unwrap();
        let deadline = Instant::now() + Duration::from_secs(2);
        while leased.alive() || locked(&lock) { assert!(Instant::now() < deadline, "disable did not stop the session group"); tokio::time::sleep(Duration::from_millis(20)).await; }
        assert!(sessions.open("fake", &revision, false, "t4", env.work("t4")).await.is_err());
        env.registry().enable("fake", true, &revision).unwrap();

        fs::write(env.repo.join("fail-open"), "").unwrap();
        for _ in 0..3 { assert_eq!(runtime::exit_code(&sessions.open("fake", &revision, false, "t5", env.work("t5")).await.err().unwrap()), 5); }
        let open = sessions.open("fake", &revision, false, "t5", env.work("t5")).await.err().unwrap();
        assert!(open.to_string().contains("60"), "{open}");
    });
}

#[test]
fn assistant_rewinds_marks_incomplete_forwards_images_and_keeps_topic_memory() {
    let Some(env) = Env::isolated("assistant_rewinds_marks_incomplete_forwards_images_and_keeps_topic_memory") else { return };
    env.register(ASSISTANT);
    runtime().block_on(async {
        let sessions = Sessions::new(&env.repo).unwrap();
        let revision = env.revision();
        let session = sessions.open("fake", &revision, false, "topic-a", env.work("topic-a")).await.unwrap();
        let (events, outcome) = turn(&session, "rewind").await;
        assert!(matches!(&events[..], [TurnEvent::Delta(a), TurnEvent::Rewind(0), TurnEvent::Delta(b)] if a == "半句" && b == "完整回答"));
        assert!(matches!(outcome, Ok(Outcome::Done { proposal: None, incomplete: true })));
        let png = b"\x89PNG\r\n\x1a\npixels".to_vec();
        let jpeg = b"\xFF\xD8\xFFjpeg".to_vec();
        let images = vec![
            TurnImage { bytes: png, ext: "png", mime: "image/png", label: "使用者貼上的圖片 1".into() },
            TurnImage { bytes: jpeg, ext: "jpg", mime: "image/jpeg", label: "專案檔案 a.psd 的預覽".into() },
        ];
        let (events, outcome) = turn_with(&session, "images", images).await;
        assert!(matches!(outcome, Ok(Outcome::Done { .. })));
        assert_eq!(delta(&events), "image/png|使用者貼上的圖片 1|14|True;image/jpeg|專案檔案 a.psd 的預覽|7|True;topic-a");
        let failure = turn(&session, "unsupported").await.1.err().unwrap();
        assert_eq!((runtime::exit_code(&failure), failure.to_string().as_str()), (2, "目前的模型看不到圖片。"));
        assert!(session.alive());
        assert_eq!(delta(&turn(&session, "remember").await.0), "1");
        assert!(sessions.close(&session.id).await);
        let again = sessions.open("fake", &revision, false, "topic-a", env.work("topic-a")).await.unwrap();
        assert!(!std::sync::Arc::ptr_eq(&session, &again));
        assert_eq!(delta(&turn(&again, "remember").await.0), "2");
        sessions.close_topic("topic-a").await;
        assert!(!again.alive());
        assert_eq!(sessions.live(), 0);
    });
}

#[test]
fn local_registration_points_and_writable_dirs() {
    let Some(env) = Env::isolated("local_registration_points_and_writable_dirs") else { return };
    let host = CapabilitySet::new();
    env.register("");
    let registry = env.registry();
    assert_eq!(registry.judges().unwrap(), ["fake"]);
    assert!(registry.assistants().unwrap().is_empty());
    let plain = registry.list(&[]).unwrap().0.into_iter().find(|p| p.id == "fake").unwrap().revision;
    assert!(registry.resolve_point("fake", Point::Assistant, &host).is_err());

    env.register(ASSISTANT);
    let registry = env.registry();
    assert!(registry.judges().unwrap().is_empty());
    let assistant = registry.assistants().unwrap();
    assert_eq!((assistant[0].label.as_str(), assistant[0].idle_timeout_sec), ("測試助理", 600));
    assert_ne!(assistant[0].revision, plain);
    assert!(registry.resolve_point("fake", Point::Judge, &host).is_err());
    assert!(registry.resolve_point("fake", Point::Assistant, &host).unwrap().program.writable_dirs.is_empty());

    let state = env.home.join("state");
    fs::create_dir_all(&state).unwrap();
    fs::create_dir_all(env.home.join("data/repograph/plugins")).unwrap();
    fs::create_dir_all(env.home.join(".config/repograph/keys")).unwrap();
    env.register(&format!("{ASSISTANT}\nwritable_state_dirs = [{state:?}]"));
    assert_eq!(&*env.registry().resolve_point("fake", Point::Assistant, &host).unwrap().program.writable_dirs, [state]);
    for bad in [env.home.clone(), env.repo.clone(), env.repo.join("..").join("repo"), env.home.join(".config/repograph/keys"), env.home.join("data"), PathBuf::from("/tmp"), env.home.join("missing")] {
        env.register(&format!("{ASSISTANT}\nwritable_state_dirs = [{bad:?}]"));
        assert!(env.registry().resolve_point("fake", Point::Assistant, &host).is_err(), "{bad:?} must be refused");
    }
    env.register("points = [\"judge\"]\nwritable_state_dirs = [\"/tmp\"]");
    let (list, warning) = env.registry().list(&[]).unwrap();
    assert!(warning.is_some() && list.iter().all(|p| p.id != "fake"));
    env.register("points = [\"extractor\"]");
    assert!(env.registry().list(&[]).unwrap().1.is_some());
}
