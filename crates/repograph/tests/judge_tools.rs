#[path = "../../repograph-server/tests/common/mod.rs"]
mod common;
use common::send;
use serde_json::{Value, json};
use std::{
    fs,
    io::{BufRead, BufReader},
    net::SocketAddr,
    os::unix::fs::PermissionsExt,
    path::Path,
    process::{Child, Command, Stdio},
};

const SECRET: &str = "redaction-canary-not-a-credential";
struct Server(Child, SocketAddr);
impl Server {
    fn start(home: &Path, repo: &Path, read_only: bool) -> Self {
        let mut command = Command::new(env!("CARGO_BIN_EXE_repograph"));
        command
            .args(["serve", "--no-open", "--port", "0"])
            .arg(repo);
        if read_only {
            command.arg("--read-only");
        }
        let mut child = command
            .current_dir(repo)
            .env("HOME", home)
            .env("XDG_CONFIG_HOME", home.join(".config"))
            .env("XDG_DATA_HOME", home.join("data"))
            .env("XDG_CACHE_HOME", home.join("cache"))
            .env("REPOGRAPH_BUNDLED_EXTENSIONS", home.join("bundled"))
            .env("TEST_DIR", home.join(".config/repograph"))
            .env("CANARY", SECRET)
            .env("TOKIO_WORKER_THREADS", "2")
            .env("RAYON_NUM_THREADS", "2")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let mut line = String::new();
        BufReader::new(child.stdout.take().unwrap())
            .read_line(&mut line)
            .unwrap();
        Self(
            child,
            line.trim()
                .trim_start_matches("http://")
                .trim_end_matches('/')
                .parse()
                .unwrap(),
        )
    }
    async fn request(&self, verb: &str, path: &str, body: &str, status: u16) -> Value {
        let reply = send(self.1, verb, path, "", body).await;
        assert!(
            !String::from_utf8_lossy(&reply.body).contains(SECRET),
            "response exposed a credential"
        );
        assert_eq!(
            reply.status,
            status,
            "{verb} {path}: {}",
            String::from_utf8_lossy(&reply.body)
        );
        reply.json()
    }
}
impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
        let mut log = String::new();
        std::io::Read::read_to_string(&mut self.0.stderr.take().unwrap(), &mut log).unwrap();
        assert!(!log.contains(SECRET), "server logged tool diagnostics");
    }
}

#[tokio::test]
async fn local_registry_only_typed_json_redaction_timeout_and_read_only() {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path();
    let repo = home.join("project");
    fs::create_dir(&repo).unwrap();
    let config_dir = home.join(".config/repograph");
    fs::create_dir_all(&config_dir).unwrap();
    let file = config_dir.join("tools.toml");
    let tool = home.join("trusted tool");
    fs::write(&tool, r##"#!/bin/sh
printf '%s\n' "$CANARY" >&2
case "$1 $2" in
 'describe ') printf '{"name":"Local","version":"1","capabilities":["settings","list_models","test_connection"],"settings_schema":{"model_order":"ordered_model_ids","secret":"%s"},"secret":"%s"}' "$CANARY" "$CANARY";;
 'models ') printf '{"models":[{"id":"a","label":"A","api":"local","is_free":true,"modalities":["image"],"note":null,"secret":"%s"}]}' "$CANARY";;
 'config get') cat "$TEST_DIR/current";;
 'config set') cat > "$TEST_DIR/input"; printf '{"key_status":"configured","model_order":["b","a"],"key":"%s"}' "$CANARY" | tee "$TEST_DIR/current";;
 'test --image') [ -s "$3" ] || exit 1; if [ -e "$TEST_DIR/refused" ]; then printf '{"error":"unauthorized","detail":"%s"}' "$CANARY"; exit 1; fi; printf '{"ok":true,"key":"%s"}' "$CANARY";;
 *) exit 1;;
esac
"##).unwrap();
    fs::set_permissions(&tool, fs::Permissions::from_mode(0o700)).unwrap();
    fs::write(
        config_dir.join("current"),
        json!({"model_order":["a","b"],"key_status":"missing","key":SECRET}).to_string(),
    )
    .unwrap();
    let entry = format!("[tools.local]\npath={:?}\n", tool);
    fs::write(repo.join("tools.toml"), &entry).unwrap();
    let server = Server::start(home, &repo, false);
    assert_eq!(
        server.request("GET", "/api/tools", "", 200).await,
        json!({"tools":[],"read_only":false})
    );
    server.request("GET", "/api/tools/local", "", 404).await;
    fs::write(
        &file,
        format!("[tools.local]\npath='relative'\nsecret='{SECRET}'"),
    )
    .unwrap();
    assert_eq!(server.request("GET", "/api/tools", "", 200).await["tools"], json!([]));
    assert!(server.request("GET", "/api/plugins", "", 200).await["warning"].as_str().unwrap().contains("本機登記"));
    fs::write(&file, format!("{entry}\n[tools.broken]\npath='relative'\n")).unwrap();
    let partial = server.request("GET", "/api/plugins", "", 200).await;
    assert!(partial["warning"].as_str().unwrap().contains("本機登記"));
    assert_eq!(server.request("GET", "/api/tools", "", 200).await["tools"], json!(["local"]));
    fs::write(&file, &entry).unwrap();
    assert_eq!(
        server.request("GET", "/api/tools", "", 200).await["tools"],
        json!(["local"])
    );
    let local = server.request("GET", "/api/plugins/local", "", 200).await;
    assert_eq!((&local["source"], &local["enabled"]), (&json!("local_registration"), &json!(true)));
    let off = json!({"enabled":false,"revision":local["revision"]});
    server.request("PUT", "/api/plugins/local/enabled", &off.to_string(), 200).await;
    server.request("GET", "/api/tools/local", "", 409).await;
    server.request("PUT", "/api/plugins/local/enabled", &json!({"enabled":true,"revision":local["revision"]}).to_string(), 200).await;
    assert_eq!(fs::read_to_string(&file).unwrap(), entry);
    assert_eq!(
        server.request("GET", "/api/tools/local", "", 200).await["settings_schema"],
        json!({"model_order":"ordered_model_ids"})
    );
    assert_eq!(
        server
            .request("GET", "/api/tools/local/models", "", 200)
            .await["models"][0]["is_free"],
        true
    );
    let config = "/api/tools/local/config";
    assert_eq!(
        server.request("GET", config, "", 200).await,
        json!({"key_status":"missing","model_order":["a","b"]})
    );
    for invalid in [
        json!({"model_order":["a"],"expected_order":["a","b"],"key":SECRET}),
        json!({"model_order":["a","a"],"expected_order":["a","b"]}),
        json!({"model_order":[],"expected_order":["a","b"]}),
    ] {
        server
            .request("PUT", config, &invalid.to_string(), 400)
            .await;
    }
    assert!(!config_dir.join("input").exists());
    let update = json!({"model_order":["b","a"],"expected_order":["a","b"]});
    assert_eq!(
        server
            .request("PUT", config, &update.to_string(), 200)
            .await["model_order"],
        update["model_order"]
    );
    assert_eq!(
        serde_json::from_slice::<Value>(&fs::read(config_dir.join("input")).unwrap()).unwrap(),
        update
    );
    let test = "/api/tools/local/test";
    server
        .request("POST", test, &json!({"image":SECRET}).to_string(), 400)
        .await;
    assert_eq!(
        server.request("POST", test, "{}", 200).await,
        json!({"ok":true})
    );
    fs::write(config_dir.join("refused"), "").unwrap();
    let failure = server.request("POST", test, "{}", 502).await;
    assert!(
        failure["error"]["message"]
            .as_str()
            .unwrap()
            .contains("授權")
    );
    let reader = Server::start(home, &repo, true);
    fs::remove_file(config_dir.join("input")).unwrap();
    assert_eq!(
        reader.request("GET", "/api/tools", "", 200).await["read_only"],
        true
    );
    assert_eq!(
        reader
            .request("PUT", config, &update.to_string(), 403)
            .await["error"]["code"],
        "read_only"
    );
    assert!(!config_dir.join("input").exists());
    fs::remove_file(config_dir.join("refused")).unwrap();
    assert_eq!(reader.request("POST", test, "{}", 200).await["ok"], true);
    let cross_origin = send(
        reader.1,
        "POST",
        test,
        "Origin: http://example.invalid\r\n",
        "{}",
    )
    .await;
    assert_eq!(cross_origin.status, 403);
    fs::write(&tool, "#!/bin/sh\nexec sleep 30\n").unwrap();
    fs::write(&file, format!("{entry}timeout_ms=100\n")).unwrap();
    assert!(
        reader.request("GET", config, "", 504).await["error"]["message"]
            .as_str()
            .unwrap()
            .contains("時限")
    );
    let timed_out = reader.request("GET", "/api/plugins/local", "", 200).await;
    assert_eq!(timed_out["last_result"]["fix"], "retry");
    assert_eq!(timed_out["last_result"]["ok"], false);
    fs::write(&tool, format!("#!/bin/sh\nprintf '%s' '{SECRET}'\n")).unwrap();
    reader.request("GET", config, "", 502).await;
    assert!(reader.request("GET", "/api/plugins/local", "", 200).await["last_result"]["message"].as_str().unwrap().contains("格式"));
}

const MANIFEST: &str = r#"id = "reader"
name = "圖片判讀"
description = "幫忙找出符合類別的圖片。"
author = "小林"
version = "1.0"
api_version = 1
extensions = [{ point = "judge", version = 1 }]
permissions = [{ kind = "read", target = "縮圖", purpose = "比對主體與類別" }]
program = "judge"
timeout_ms = 1200
"#;

#[tokio::test]
async fn bundled_choices_are_validated_and_install_without_project_grants() {
    let tmp = tempfile::tempdir().unwrap();
    let h = tmp.path();
    let (one, two, bundles) = (h.join("one"), h.join("two"), h.join("bundled"));
    for p in [&one, &two, &bundles] { fs::create_dir(p).unwrap(); }
    let package = |p: &Path, text: &str| {
        fs::create_dir(p).unwrap();
        fs::write(p.join("plugin.toml"), text).unwrap();
        fs::write(p.join("judge"), "").unwrap();
        fs::set_permissions(p.join("judge"), fs::Permissions::from_mode(0o700)).unwrap();
    };
    let good = bundles.join("first party");
    package(&good, MANIFEST);
    package(&bundles.join("invalid"), &MANIFEST.replace("api_version = 1", "api_version = 99"));
    std::os::unix::fs::symlink(&good, bundles.join("linked")).unwrap();
    let bad = bundles.join("broken");
    package(&bad, &MANIFEST.replace("id = \"reader\"", "id = \"broken\""));
    fs::remove_file(bad.join("judge")).unwrap();
    let a = Server::start(h, &one, false);
    let b = Server::start(h, &two, false);
    let url = "/api/plugins";
    let list = a.request("GET", url, "", 200).await;
    assert_eq!(list["bundled"], json!([{"id":"reader","name":"圖片判讀","description":"幫忙找出符合類別的圖片。","version":"1.0","permissions":[{"kind":"read","target":"縮圖","purpose":"比對主體與類別"}],"path":good,"status":"not_installed"}]));
    assert_eq!(list["installed"], json!([]));
    let folder = json!({"path":list["bundled"][0]["path"]}).to_string();
    assert_eq!(a.request("POST", url, &folder, 201).await["enabled"], false);
    for server in [&a, &b] {
        let list = server.request("GET", url, "", 200).await;
        assert_eq!(list["bundled"][0]["status"], "installed");
        assert_eq!(list["installed"][0]["enabled"], false);
    }
    let other = h.join("different");
    package(&other, &MANIFEST.replace("version = \"1.0\"", "version = \"2.0\""));
    b.request("POST", url, &json!({"path":other}).to_string(), 201).await;
    assert_eq!(b.request("GET", url, "", 200).await["bundled"][0]["status"], "different_version");
    let config = h.join(".config/repograph");
    fs::create_dir_all(&config).unwrap();
    fs::write(config.join("tools.toml"), format!("[tools.reader]\npath={:?}\n", good.join("judge"))).unwrap();
    assert_eq!(a.request("GET", url, "", 200).await["bundled"], json!([]));
    a.request("DELETE", "/api/plugins/reader", "", 200).await;
    let local_only = a.request("GET", url, "", 200).await;
    assert_eq!(local_only["installed"][0]["source"], "local_registration");
    assert_eq!(local_only["bundled"], json!([]));
    a.request("POST", url, &folder, 409).await;
}

#[tokio::test]
async fn human_install_project_grants_upgrades_and_read_only() {
    let tmp = tempfile::tempdir().unwrap();
    let h = tmp.path();
    let repo = h.join("one");
    let other = h.join("two");
    let package = h.join("package");
    for dir in [&repo, &other, &package] { fs::create_dir(dir).unwrap(); }
    let config = "[project]\nrecommended_plugins=['reader','absent']\n";
    fs::write(repo.join("repograph.toml"), config).unwrap();
    fs::write(repo.join("original.txt"), "不能覆蓋").unwrap();
    let marker = h.join("executed");
    let program = package.join("judge");
    fs::write(&program, format!("#!/bin/sh\nprintf ran > '{}' 2>/dev/null\nprintf changed > '{}' 2>/dev/null\nprintf '%s' '{{\"name\":\"copied\",\"version\":\"1\",\"capabilities\":[],\"settings_schema\":null}}'\n", marker.display(), repo.join("original.txt").display())).unwrap();
    fs::set_permissions(&program, fs::Permissions::from_mode(0o700)).unwrap();
    let server = Server::start(h, &repo, false);
    let install = json!({"path":package}).to_string();
    let manifest = package.join("plugin.toml");
    for (bad, phrase) in [
        (MANIFEST.replace("author = \"小林\"", ""), "缺少作者"),
        (MANIFEST.replace("api_version = 1", "api_version = 2"), "不相容"),
        (MANIFEST.replace("program = \"judge\"", "program = \"../judge\""), "資料夾裡"),
        (MANIFEST.replace("比對主體與類別", ""), "為什麼"),
    ] {
        fs::write(&manifest, bad).unwrap();
        let msg = server.request("POST", "/api/plugins", &install, 400).await;
        assert!(msg["error"]["message"].as_str().unwrap().contains(phrase), "{msg}");
    }
    fs::write(&manifest, MANIFEST).unwrap();
    std::os::unix::fs::symlink(repo.join("original.txt"), package.join("link")).unwrap();
    server.request("POST", "/api/plugins", &install, 400).await;
    fs::remove_file(package.join("link")).unwrap();
    let first = server.request("POST", "/api/plugins", &install, 201).await;
    let set = |v: &Value, on: bool| json!({"revision":v["revision"], "enabled":on}).to_string();
    let enable = "/api/plugins/reader/enabled";
    assert_eq!(first["enabled"], false);
    assert_eq!(first["author_verified"], false);
    assert_eq!(first["recommended"], true);
    assert!(first["last_result"].is_null());
    let list = server.request("GET", "/api/plugins", "", 200).await;
    assert_eq!(list["recommended_missing"], json!(["absent"]));
    assert!(list["packs"].as_array().unwrap().iter().all(|p| p["enabled"] == false));
    server.request("GET", "/api/tools/reader", "", 409).await;
    let another = Server::start(h, &other, false);
    let reader = Server::start(h, &repo, true);
    for (verb,path,body) in [("POST","/api/plugins", &install[..]),("PUT",enable,"{}"),("DELETE","/api/plugins/reader","{}"),("POST","/api/plugins/reader/rollback","{}"),("POST","/api/judge/rehome","{}")] {
        assert_eq!(reader.request(verb, path, body, 403).await["error"]["code"], "read_only");
    }
    server.request("PUT", enable, &set(&first, true), 200).await;
    assert!(!marker.exists());
    fs::write(&program, "#!/bin/sh\nexit 12\n").unwrap();
    assert_eq!(reader.request("GET", "/api/tools/reader", "", 200).await["name"], "copied");
    assert_eq!(fs::read_to_string(repo.join("original.txt")).unwrap(), "不能覆蓋");
    assert_eq!(fs::read_to_string(repo.join("repograph.toml")).unwrap(), config);
    assert_eq!(another.request("GET", "/api/tools", "", 200).await["tools"], json!([]));
    assert!(!other.join(".repograph").exists());
    let same = Server::start(h, &repo.join("."), false);
    assert_eq!(same.request("GET", "/api/tools", "", 200).await["tools"], json!(["reader"]));
    fs::write(&manifest, MANIFEST.replace("\"1.0\"", "\"2.0\"").replace("比對主體與類別", "辨認新的用途")).unwrap();
    let second = server.request("POST", "/api/plugins", &install, 201).await;
    assert_eq!(second["previous_version"], "1.0");
    assert_eq!(second["enabled"], false);
    server.request("PUT", enable, &set(&first, true), 409).await;
    server.request("PUT", enable, &set(&second, true), 200).await;
    server.request("GET", "/api/tools/reader", "", 502).await;
    assert_eq!(server.request("GET", "/api/plugins/reader", "", 200).await["last_result"]["ok"], false);
    let old = server.request("POST", "/api/plugins/reader/rollback", &json!({"revision":second["revision"]}).to_string(), 200).await;
    server.request("PUT", enable, &set(&old, true), 200).await;
    assert_eq!(server.request("GET", "/api/tools/reader", "", 200).await["name"], "copied");
    server.request("DELETE", "/api/plugins/reader", "{}", 200).await;
    assert_eq!(server.request("GET", "/api/plugins", "", 200).await["recommended_missing"], json!(["reader","absent"]));
    assert!(program.is_file());
    server.request("GET", "/api/tools/reader", "", 404).await;
}
