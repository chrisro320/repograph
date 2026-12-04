// Exercise the real server in its own HOME: never set global environment or touch the user's registry.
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
            .env("XDG_CACHE_HOME", home.join("cache"))
            .env("TEST_DIR", home)
            .env("CANARY", SECRET)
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
        home.join("current"),
        json!({"model_order":["a","b"],"key_status":"missing","key":SECRET}).to_string(),
    )
    .unwrap();
    let entry = format!("[tools.local]\npath={:?}\n", tool);
    fs::write(repo.join("tools.toml"), &entry).unwrap(); // Incorrect location: never a registry.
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
    server.request("GET", "/api/tools", "", 500).await;
    fs::write(&file, &entry).unwrap();
    assert_eq!(
        server.request("GET", "/api/tools", "", 200).await["tools"],
        json!(["local"])
    );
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
    assert!(!home.join("input").exists());
    let update = json!({"model_order":["b","a"],"expected_order":["a","b"]});
    assert_eq!(
        server
            .request("PUT", config, &update.to_string(), 200)
            .await["model_order"],
        update["model_order"]
    );
    assert_eq!(
        serde_json::from_slice::<Value>(&fs::read(home.join("input")).unwrap()).unwrap(),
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
    fs::write(home.join("refused"), "").unwrap();
    let failure = server.request("POST", test, "{}", 502).await;
    assert!(
        failure["error"]["message"]
            .as_str()
            .unwrap()
            .contains("授權")
    );
    let reader = Server::start(home, &repo, true);
    fs::remove_file(home.join("input")).unwrap();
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
    assert!(!home.join("input").exists());
    fs::remove_file(home.join("refused")).unwrap();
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
    fs::write(&tool, format!("#!/bin/sh\nprintf '%s' '{SECRET}'\n")).unwrap();
    reader.request("GET", config, "", 502).await;
}
