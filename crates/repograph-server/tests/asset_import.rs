use axum::{body::{Body, to_bytes}, http::{Request, StatusCode}};
use serde_json::{Value, json};
use std::fs;
use tower::ServiceExt;

fn fixture(read_only: bool) -> (tempfile::TempDir, axum::Router) {
    let root = tempfile::tempdir().unwrap();
    fs::write(root.path().join("repograph.toml"), "[[taxonomy.assets]]\nid='role'\nlabel='Role'\n[[taxonomy.assets]]\nid='role/god'\nlabel='God'\n").unwrap();
    let app = repograph_server::router(root.path().into(), None, None, 3010, read_only, None).unwrap();
    (root, app)
}

async fn call(app: &axum::Router, path: &str, files: &[(&str, &str)], revision: Option<&str>, status: StatusCode) -> Value {
    let mut req = Request::builder().uri(path).header("Host", "127.0.0.1:3010");
    if let Some(value) = revision { req = req.header("If-Match", value); }
    let mut body = String::new();
    if !files.is_empty() {
        req = req.method("POST").header("Content-Type", "multipart/form-data; boundary=parts");
        for (name, data) in files {
            body.push_str(&format!("--parts\r\nContent-Disposition: form-data; name=\"files\"; filename=\"{name}\"\r\nContent-Type: application/octet-stream\r\n\r\n{data}\r\n"));
        }
        body.push_str("--parts--\r\n");
    } else if path == "/api/undo" {
        req = req.method("POST").header("Content-Type", "application/json");
    }
    let response = app.clone().oneshot(req.body(Body::from(body)).unwrap()).await.unwrap();
    let code = response.status();
    let bytes = to_bytes(response.into_body(), 1 << 20).await.unwrap();
    assert_eq!(code, status, "{path}: {}", String::from_utf8_lossy(&bytes));
    serde_json::from_slice(&bytes).unwrap()
}

const IMPORT: &str = "/api/assets/import?category=role%2Fgod";

#[tokio::test]
async fn batch_drop_keeps_names_bytes_and_category_and_undo_only_removes_new_files() {
    let (root, app) = fixture(false);
    let dir = root.path().join("Imports");
    fs::create_dir(&dir).unwrap();
    fs::write(dir.join("model.glb"), "previous").unwrap();
    let initial = call(&app, "/api/catalog/planned", &[], None, StatusCode::OK).await;
    let upload = [("model.glb", "glTF-one"), ("model.glb", "glTF-two"), ("角色.PSD", "8BPS"), ("file.psb", "8BPS-big")];
    let result = call(&app, IMPORT, &upload, initial["revision"].as_str(), StatusCode::OK).await;
    let paths = &result["item"]["paths"];
    assert_eq!(*paths, json!(["Imports/model (2).glb", "Imports/model (3).glb", "Imports/角色.PSD", "Imports/file.psb"]));
    for (i, file) in upload.iter().enumerate() {
        assert_eq!(fs::read(root.path().join(paths[i].as_str().unwrap())).unwrap(), file.1.as_bytes());
    }
    let list = call(&app, "/api/assets?category=role%2Fgod&descendants=0&include_noise=0", &[], None, StatusCode::OK).await;
    assert_eq!(list["total"], 4);
    let psd = call(&app, "/api/assets?kind=psd", &[], None, StatusCode::OK).await;
    assert_eq!(psd["total"], 2);
    let undone = call(&app, "/api/undo", &[], result["revision"].as_str(), StatusCode::OK).await;
    assert_eq!(undone["files"], true);
    assert_eq!(undone["revision"], initial["revision"]);
    assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
    assert_eq!(fs::read(dir.join("model.glb")).unwrap(), b"previous");
    assert_no_uploads(root.path());
}

fn assert_no_uploads(root: &std::path::Path) {
    assert!(fs::read_dir(root.join(".repograph")).into_iter().flatten().all(|e| !e.unwrap().file_name().to_string_lossy().starts_with(".import-")));
}

#[tokio::test]
async fn failed_batch_cannot_escape_or_leave_partial_files() {
    let (root, app) = fixture(false);
    let initial = call(&app, "/api/catalog/planned", &[], None, StatusCode::OK).await;
    let revision = initial["revision"].as_str();
    let valid = [("good.glb", "glTF")];
    for bad in [("../bad.psd", "x"), ("bad.exe", "x"), ("bad.glb", ""), ("NUL.psd", "x")] {
        call(&app, IMPORT, &[valid[0], bad], revision, StatusCode::BAD_REQUEST).await;
    }
    call(&app, IMPORT, &valid, None, StatusCode::BAD_REQUEST).await;
    call(&app, IMPORT, &valid, Some("stale"), StatusCode::CONFLICT).await;
    call(&app, "/api/assets/import?category=unknown", &valid, revision, StatusCode::BAD_REQUEST).await;
    assert!(!root.path().join("Imports").exists());
    assert_no_uploads(root.path());
    let (_readonly, locked) = fixture(true);
    call(&locked, IMPORT, &valid, revision, StatusCode::FORBIDDEN).await;
}

#[cfg(unix)]
#[tokio::test]
async fn symlink_destinations_are_never_followed() {
    let (root, app) = fixture(false);
    let outside = tempfile::tempdir().unwrap();
    let initial = call(&app, "/api/catalog/planned", &[], None, StatusCode::OK).await;
    std::os::unix::fs::symlink(outside.path(), root.path().join("Imports")).unwrap();
    call(&app, IMPORT, &[("file.glb", "glTF")], initial["revision"].as_str(), StatusCode::BAD_REQUEST).await;
    assert!(fs::read_dir(outside.path()).unwrap().next().is_none());
    assert_no_uploads(root.path());
}
