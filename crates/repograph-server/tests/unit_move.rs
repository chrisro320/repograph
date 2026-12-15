mod common;

use common::send;
use serde_json::{Value, json};
use std::{fs, net::SocketAddr, path::PathBuf};

const CONFIG: &str = r#"
[[units]]
id = "card"
label = "Collections"
roots = ["work/*", "queue/*", "vault/**"]
manifest = "index.md"
status = "frontmatter:phase"
[units.status_labels]
review = "Awaiting sign-off"
hold = "Paused"
[[units.groups]]
id = "closed"
label = "Filed"
under = "vault"
status_labels = { review = "Accepted" }
on_enter = { move_to = "vault" }
[[units.groups]]
id = "open"
label = "Open"
status = ["draft", "open"]
on_enter = { move_to = "work", set_status = "open", set_checkbox = { label = "Hold", checked = false } }
[[units.groups]]
id = "hold"
label = "On hold"
status = ["hold"]
on_enter = { move_to = "work", set_status = "hold", set_checkbox = { label = "Hold", checked = true } }
[[units.groups]]
id = "review"
label = "Review"
status = ["review", "halted", "withdrawn"]
on_enter = { move_to = "queue", set_status = "review", set_checkbox = { label = "Hold", checked = false } }
[[units.groups]]
id = "notes"
label = "Notes"
status = ["notes"]
"#;
const ORIGINAL: &str = "---\r\nphase: draft  # keep this comment\r\ntitle: Card\r\n---\r\n# One\r\n\r\n- [ ] Hold\r\n\r\n## Criteria\r\n- [X] Hold\r\n";
const START: &str = "work/one";
const QUEUE: &str = "queue/one";

struct Fixture {
    root: tempfile::TempDir,
    addr: SocketAddr,
    server: tokio::task::JoinHandle<std::io::Result<()>>,
}
impl Drop for Fixture {
    fn drop(&mut self) { self.server.abort(); }
}
impl Fixture {
    async fn new(read_only: bool) -> Self {
        Self::configured(read_only, CONFIG).await
    }
    async fn configured(read_only: bool, config: &str) -> Self {
        Self::with_files(read_only, config, &[]).await
    }
    async fn with_files(read_only: bool, config: &str, docs: &[&str]) -> Self {
        let root = tempfile::tempdir().unwrap();
        let r = root.path();
        fs::create_dir_all(r.join("work/one/notes")).unwrap();
        fs::write(r.join("repograph.toml"), config).unwrap();
        fs::write(r.join("work/one/index.md"), ORIGINAL).unwrap();
        fs::write(r.join("work/one/notes/one.md"), "unchanged").unwrap();
        for path in docs {
            let file = r.join(path);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, format!("# {path}")).unwrap();
        }
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let router = repograph_server::router(r.into(), None, None, addr.port(), read_only, None).unwrap();
        let server = tokio::spawn(repograph_server::listen(listener, router));
        let fixture = Self { root, addr, server };
        fixture.get("/api/units").await;
        fixture
    }
    fn path(&self, p: &str) -> PathBuf { self.root.path().join(p) }
    fn manifest(&self, id: &str) -> Vec<u8> { fs::read(self.path(id).join("index.md")).unwrap() }
    async fn call(&self, method: &str, path: &str, rev: Option<&str>, body: Value, status: u16) -> Value {
        let h = rev.map_or_else(String::new, |r| format!("If-Match: \"{r}\"\r\n"));
        let reply = send(self.addr, method, path, &h, &body.to_string()).await;
        let value = reply.json();
        assert_eq!(reply.status, status, "{method} {path}: {value}");
        value
    }
    async fn get(&self, path: &str) -> Value { self.call("GET", path, None, Value::Null, 200).await }
    async fn mov(&self, id: &str, group: &str, rev: Option<&str>, status: u16) -> Value {
        self.call("POST", "/api/unit/move", rev, json!({"type":"card", "id":id, "group":group}), status).await
    }
    async fn undo(&self, status: u16) -> Value { self.call("POST", "/api/undo", None, json!({}), status).await }
}

#[tokio::test]
async fn unit_move_all_twelve_directions_publish_the_new_id_and_undo_byte_for_byte() {
    let f = Fixture::new(false).await;
    let list = f.get("/api/units").await;
    let targets: Vec<_> = list["types"][0]["groups"].as_array().unwrap().iter()
        .filter(|g| g["accepts_moves"] == true).map(|g| (g["id"].as_str().unwrap(), g["units"].as_array().unwrap().len())).collect();
    assert_eq!(targets, [("open", 1), ("hold", 0), ("review", 0), ("closed", 0)]);
    let mut id = START.to_owned();
    let mut saved = vec![];
    for group in ["hold", "open", "review", "open", "closed", "hold", "review", "hold", "closed", "review", "closed", "open"] {
        let before = f.manifest(&id);
        let res = f.mov(&id, group, Some("empty"), 200).await;
        let next = res["item"]["id"].as_str().unwrap();
        let dir = match group { "closed" => "vault", "review" => "queue", _ => "work" };
        assert_eq!(next, format!("{dir}/one"));
        if next != id { assert!(!f.path(&id).exists()); }
        let detail = f.get(&format!("/api/unit?type=card&id={next}")).await;
        assert_eq!(detail["group"], group);
        assert_eq!(detail["files"], 2);
        let label = match (group, detail["status"].as_str().unwrap()) {
            ("closed", "review") => "Accepted",
            (_, "review") => "Awaiting sign-off",
            (_, "hold") => "Paused",
            (_, raw) => raw,
        };
        assert_eq!(detail["status_label"], label);
        let after = f.manifest(next);
        if group == "closed" {
            assert_eq!(after, before, "location alone determines this group");
        } else {
            assert_eq!(detail["status"], group);
            let expected = ORIGINAL.replace("phase: draft", &format!("phase: {group}"));
            let expected = if group == "hold" { expected.replace("- [ ] Hold", "- [x] Hold") } else { expected };
            assert_eq!(after, expected.as_bytes());
        }
        saved.push((id, before));
        id = next.to_owned();
    }
    for (old, bytes) in saved.into_iter().rev() {
        assert_eq!(f.undo(200).await["files"], true);
        assert_eq!(f.manifest(&old), bytes);
        if id != old { assert!(!f.path(&id).exists()); }
        id = old;
    }
    f.undo(409).await;
}

#[tokio::test]
async fn unit_move_rejects_collision_stale_revision_unsafe_or_unconfigured_targets_and_read_only() {
    let f = Fixture::new(false).await;
    f.mov(START, "open", Some("empty"), 200).await;
    f.undo(409).await;
    f.mov(START, "review", None, 400).await;
    f.mov(START, "review", Some("stale"), 409).await;
    f.mov(START, "notes", Some("empty"), 400).await;
    f.mov("../outside", "review", Some("empty"), 400).await;
    fs::create_dir_all(f.path(QUEUE)).unwrap();
    f.mov(START, "review", Some("empty"), 409).await;
    assert_eq!(fs::read_dir(f.path(QUEUE)).unwrap().count(), 0);
    assert_eq!(f.manifest(START), ORIGINAL.as_bytes());
    f.undo(409).await;
    let ro = Fixture::new(true).await;
    ro.mov(START, "review", Some("empty"), 403).await;
    ro.undo(403).await;
    assert_eq!(ro.manifest(START), ORIGINAL.as_bytes());
    assert!(!ro.path("queue").exists() && !ro.path(".repograph").exists());
}

#[tokio::test]
async fn unit_move_undo_conflicts_touch_neither_location_nor_manifest() {
    let f = Fixture::new(false).await;
    f.mov(START, "review", Some("empty"), 200).await;
    let expected = f.manifest(QUEUE);
    fs::create_dir(f.path(START)).unwrap();
    f.undo(409).await;
    assert_eq!(f.manifest(QUEUE), expected);
    assert_eq!(fs::read_dir(f.path(START)).unwrap().count(), 0);
    fs::remove_dir(f.path(START)).unwrap();
    let manifest = f.path(QUEUE).join("index.md");
    fs::write(&manifest, "external manifest edit").unwrap();
    f.undo(409).await;
    assert_eq!(f.manifest(QUEUE), b"external manifest edit");
    assert!(!f.path(START).exists());
    fs::write(manifest, &expected).unwrap();
    fs::write(f.path("queue/one/notes/one.md"), b"new bytes").unwrap();
    f.undo(409).await;
    assert_eq!(f.manifest(QUEUE), expected);
    assert_eq!(fs::read(f.path("queue/one/notes/one.md")).unwrap(), b"new bytes");
    assert!(!f.path(START).exists());
}

#[cfg(unix)]
#[tokio::test]
async fn unit_move_and_undo_do_not_follow_symlinks() {
    use std::os::unix::fs::symlink;
    let f = Fixture::new(false).await;
    let external = tempfile::tempdir().unwrap();
    symlink(external.path(), f.path("queue")).unwrap();
    f.mov(START, "review", Some("empty"), 400).await;
    assert_eq!(f.manifest(START), ORIGINAL.as_bytes());
    assert_eq!(fs::read_dir(external.path()).unwrap().count(), 0);
    fs::remove_file(f.path("queue")).unwrap();
    f.mov(START, "review", Some("empty"), 200).await;
    let saved = external.path().join("outside.md");
    fs::write(&saved, f.manifest(QUEUE)).unwrap();
    let manifest = f.path(QUEUE).join("index.md");
    fs::remove_file(&manifest).unwrap();
    symlink(&saved, &manifest).unwrap();
    f.undo(409).await;
    assert!(manifest.is_symlink());
    assert_eq!(fs::read(&saved).unwrap(), ORIGINAL.replace("draft", "review").as_bytes());
    assert!(!f.path(START).exists());
}

#[tokio::test]
async fn unit_move_shares_one_lifo_history_with_catalog_writes() {
    let f = Fixture::new(false).await;
    let catalog = f.path(".repograph/catalog.json");
    let patch = |id| format!("/api/catalog/doc?path={id}/index.md");
    let a = f.call("PATCH", &patch(START), Some("empty"), json!({"note":"first"}), 200).await;
    let first = fs::read(&catalog).unwrap();
    let b = f.mov(START, "review", a["revision"].as_str(), 200).await;
    let moved = fs::read(&catalog).unwrap();
    assert_ne!(b["revision"], a["revision"]);
    assert_eq!(serde_json::from_slice::<Value>(&moved).unwrap()["docs"]["queue/one/index.md"]["note"], "first");
    f.call("PATCH", &patch(QUEUE), b["revision"].as_str(), json!({"note":"second"}), 200).await;
    let undone = f.undo(200).await;
    assert_eq!(undone["revision"], b["revision"]);
    assert_eq!(undone["files"], false);
    assert_eq!(fs::read(&catalog).unwrap(), moved);
    assert!(f.path(QUEUE).is_dir());
    let undone = f.undo(200).await;
    assert_eq!(undone["revision"], a["revision"]);
    assert_eq!(undone["files"], true);
    assert_eq!(fs::read(&catalog).unwrap(), first);
    assert_eq!(f.manifest(START), ORIGINAL.as_bytes());
    assert_eq!(f.undo(200).await["revision"], "empty");
    assert!(!catalog.exists());
    f.undo(409).await;
}

#[tokio::test]
async fn unit_move_keeps_document_authority_when_the_old_path_is_reused() {
    let old = "work/one/new.md";
    let new = "queue/one/new.md";
    let adjacent = "work/one-more/new.md";
    let f = Fixture::with_files(false, CONFIG, &["old.md", old, adjacent, "other.md"]).await;
    for (source, target) in [("old.md", old), ("work/one/notes/one.md", old), ("other.md", adjacent)] {
        f.call("PATCH", &format!("/api/catalog/doc?path={source}"), None, json!({"replaced_by":target}), 200).await;
    }
    let catalog = f.path(".repograph/catalog.json");
    let before = fs::read(&catalog).unwrap();
    let rev = f.get("/api/meta").await;
    f.mov(START, "review", rev["catalog_revision"].as_str(), 200).await;
    let moved = fs::read(&catalog).unwrap();
    assert_eq!(f.get("/api/doc?path=old.md").await["replaced_by"]["path"], new);
    assert_eq!(f.get("/api/doc?path=other.md").await["replaced_by"]["path"], adjacent);
    fs::create_dir(f.path(START)).unwrap();
    fs::write(f.path(old), "# Unrelated").unwrap();
    f.call("POST", "/api/rescan", None, json!({}), 200).await;
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        loop {
            let list = f.get("/api/docs").await;
            if list["docs"].as_array().unwrap().iter().any(|d| d["path"] == old) { break; }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    }).await.unwrap();
    assert_eq!(f.get("/api/doc?path=old.md").await["replaced_by"]["path"], new);
    assert_eq!(f.get(&format!("/api/doc?path={old}")).await["replaces"], json!([]));
    let current = f.get(&format!("/api/doc?path={new}")).await;
    let mut replaced: Vec<_> = current["replaces"].as_array().unwrap().iter().map(|d| d["path"].as_str().unwrap()).collect();
    replaced.sort_unstable();
    assert_eq!(replaced, ["old.md", "queue/one/notes/one.md"]);
    f.undo(409).await;
    assert_eq!(fs::read(&catalog).unwrap(), moved);
    assert_eq!(fs::read(f.path(old)).unwrap(), b"# Unrelated");
    fs::remove_file(f.path(old)).unwrap();
    fs::remove_dir(f.path(START)).unwrap();
    f.undo(200).await;
    assert_eq!(fs::read(catalog).unwrap(), before);
    assert_eq!(f.get("/api/doc?path=old.md").await["replaced_by"]["path"], old);
}

#[tokio::test]
async fn unit_move_can_undo_a_nested_card_then_its_parent() {
    let config = format!("{CONFIG}\n{}", r#"
[[units]]
id = "notebook"
label = "Notebook"
roots = ["work/*/notes", "queue/*/notes"]
manifest = "one.md"
status = "frontmatter:phase"
[[units.groups]]
id = "ready"
label = "Ready"
status = ["ready"]
on_enter = { set_status = "ready" }
"#);
    let f = Fixture::configured(false, &config).await;
    f.mov(START, "review", Some("empty"), 200).await;
    f.call("POST", "/api/unit/move", Some("empty"),
        json!({"type":"notebook", "id":"queue/one/notes", "group":"ready"}), 200).await;
    f.undo(200).await;
    f.undo(200).await;
    assert_eq!(f.manifest(START), ORIGINAL.as_bytes());
    assert_eq!(fs::read(f.path("work/one/notes/one.md")).unwrap(), b"unchanged");
}
