use serde_json::Value;
use std::{fs, net::SocketAddr};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
struct Reply {
    status: u16,
    headers: String,
    body: Vec<u8>,
}
impl Reply {
    fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap()
    }
}
async fn send(addr: SocketAddr, verb: &str, url: &str, headers: &str, data: &str) -> Reply {
    let mut s = tokio::net::TcpStream::connect(addr).await.unwrap();
    s.write_all(format!("{verb} {url} HTTP/1.1\r\nHost: {addr}\r\nContent-Type: application/json\r\nConnection: close\r\n{headers}Content-Length: {}\r\n\r\n{data}",data.len()).as_bytes()).await.unwrap();
    let mut bytes = Vec::new();
    s.read_to_end(&mut bytes).await.unwrap();
    let split = bytes.windows(4).position(|v| v == b"\r\n\r\n").unwrap();
    let headers = String::from_utf8_lossy(&bytes[..split]).to_ascii_lowercase();
    Reply {
        status: headers.split_whitespace().nth(1).unwrap().parse().unwrap(),
        headers,
        body: bytes[split + 4..].to_vec(),
    }
}
#[test]
fn catalog_roundtrip_stale_revision_media_ranges_and_semantic_errors() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    fs::write(root.join("tile.png"), b"some bytes").unwrap();
    fs::write(
        root.join("README.md"),
        "# 圖 集\n![tile](tile.png)\n# 圖 集",
    )
    .unwrap();
    fs::write(root.join("icon.svg"), "<svg/>").unwrap();
    let c = tempfile::tempdir().unwrap();
    let cat = c.path().join("catalog.json");
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let app = repograph_server::router(root.into(), None, Some(&cat), addr.port(), false)
                .unwrap();
            let server = tokio::spawn(repograph_server::listen(listener, app));
            exercise_http(addr, root, &cat).await;
            server.abort();
        });
}
async fn exercise_http(addr: SocketAddr, root: &std::path::Path, cat: &std::path::Path) {
    let raw = send(
        addr,
        "GET",
        "/api/file?path=tile.png",
        "Range: bytes=2-5\r\n",
        "",
    )
    .await;
    assert_eq!(raw.status, 206);
    assert_eq!(raw.body, b"me b");
    assert!(raw.headers.contains("content-range: bytes 2-5/10"));
    assert!(raw.headers.contains("content-security-policy: sandbox"));
    assert!(raw.headers.contains("x-content-type-options: nosniff"));
    assert!(raw.headers.contains("etag:"));
    let svg = send(addr, "GET", "/api/thumb?path=icon.svg", "", "").await;
    assert_eq!(svg.status, 200);
    assert!(svg.headers.contains("immutable"));
    assert_eq!(svg.body, b"<svg/>");
    let txt = send(addr, "GET", "/api/text?path=tile.png", "", "").await;
    assert_eq!(txt.status, 415);
    assert_eq!(txt.json()["error"]["code"], "bad_request");
    let nogit = send(addr, "GET", "/api/git/summary", "", "").await;
    assert_eq!(nogit.status, 501);
    assert_eq!(nogit.json()["error"]["code"], "git_unavailable");

    let input = r#"{"title":"tile","target_path":"tile.png"}"#;
    assert_eq!(
        send(
            addr,
            "POST",
            "/api/catalog/planned",
            "Origin: http://elsewhere.invalid\r\n",
            input
        )
        .await
        .status,
        403
    );
    assert_eq!(
        send(
            addr,
            "POST",
            "/api/catalog/planned",
            "",
            r#"{"title":"  ","target_path":"a.png"}"#
        )
        .await
        .status,
        400
    );
    let response = send(
        addr,
        "POST",
        "/api/catalog/planned",
        "If-Match: empty\r\n",
        input,
    )
    .await;
    assert_eq!(response.status, 201);
    let plan = response.json();
    assert_eq!(plan["item"]["fulfilled"], true);
    let url = format!(
        "/api/catalog/planned/{}",
        plan["item"]["id"].as_str().unwrap()
    );
    assert_eq!(
        send(addr, "PATCH", &url, "", r#"{"note":"made"}"#)
            .await
            .json()["item"]["note"],
        "made"
    );

    let response = send(
        addr,
        "PATCH",
        "/api/catalog/asset?path=tile.png",
        "",
        r#"{"category":"icon","tags":["ui"],"review_note":"clear"}"#,
    )
    .await;
    assert_eq!(response.status, 200);
    let meta = response.json();
    assert_eq!(meta["item"]["status"], "in_review");
    let stale = send(
        addr,
        "PATCH",
        "/api/catalog/asset?path=tile.png",
        "If-Match: empty\r\n",
        r#"{"status":"rejected"}"#,
    )
    .await;
    assert_eq!(stale.status, 409);
    assert!(
        stale.json()["error"]["message"]
            .as_str()
            .unwrap()
            .contains(meta["revision"].as_str().unwrap())
    );
    let p = send(
        addr,
        "GET",
        "/api/assets?kind=image&status=in_review&ref=referenced&category=icon&q=clear&sort=-size",
        "",
        "",
    )
    .await;
    assert_eq!(p.json()["total"], 1);
    let detail = send(addr, "GET", "/api/asset?path=tile.png", "", "")
        .await
        .json();
    assert_eq!(detail["meta"]["tags"][0], "ui");
    assert_eq!(detail["refs"][0]["from"], "README.md");
    let cleared = send(
        addr,
        "PATCH",
        "/api/catalog/asset?path=tile.png",
        "",
        r#"{"category":null}"#,
    )
    .await
    .json();
    assert_eq!(cleared["item"]["review_note"], "clear");
    assert_eq!(cleared["item"]["category"], Value::Null);

    let doc = send(addr, "GET", "/api/doc?path=README.md", "", "")
        .await
        .json();
    assert_eq!(doc["headings"][1]["slug"], "圖-集-1");
    assert_eq!(doc["headings"][1]["line"], 3);
    assert_eq!(doc["links"][0]["raw"], "tile.png");
    assert_eq!(
        send(addr, "GET", "/api/docs", "", "").await.json()["docs"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(send(addr, "DELETE", &url, "", "").await.status, 200);
    assert!(
        send(addr, "GET", "/api/catalog/planned", "", "")
            .await
            .json()["items"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    let d: Value = serde_json::from_slice(&fs::read(cat).unwrap()).unwrap();
    assert_eq!(d["assets"]["tile.png"]["status"], "in_review");
    assert!(!root.join(".repograph").exists());
}

#[test]
fn jpeg_named_png_has_matching_thumbnail_raw_blob_and_hygiene_evidence() {
    use std::process::Command;
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    fs::create_dir(root.join("art")).unwrap();
    fs::create_dir(root.join("dist")).unwrap();
    let path = root.join("art/pic.png");
    image::RgbImage::from_pixel(12, 8, image::Rgb([10, 90, 200]))
        .save_with_format(&path, image::ImageFormat::Jpeg)
        .unwrap();
    fs::copy(&path, root.join("dist/copy.png")).unwrap();
    fs::write(root.join("art/unreadable.jpg"), b"\xff\xd8\xfftruncated").unwrap();
    for args in [
        &["init", "-q"][..],
        &["add", "--", "art/pic.png"],
        &[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@invalid",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "-qm",
            "fixture",
        ],
    ] {
        assert!(
            Command::new("git")
                .arg("-C")
                .arg(root)
                .args(args)
                .status()
                .unwrap()
                .success()
        );
    }
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(check_formats(root));
    fs::remove_dir_all(repograph_core::thumbs::cache::location(root).unwrap()).unwrap();
}
async fn check_formats(root: &std::path::Path) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let app = repograph_server::router(root.into(), None, None, addr.port(), true).unwrap();
    let service = tokio::spawn(repograph_server::listen(listener, app));
    for url in [
        "/api/file?path=art/pic.png",
        "/api/git/blob?rev=HEAD&path=art/pic.png",
    ] {
        let r = send(addr, "GET", url, "Range: bytes=0-2\r\n", "").await;
        assert_eq!(r.status, 206);
        assert_eq!(r.body, b"\xff\xd8\xff");
        assert!(r.headers.contains("content-type: image/jpeg"));
    }
    let thumb = send(addr, "GET", "/api/thumb?path=art/pic.png&w=160", "", "").await;
    assert_eq!(thumb.status, 200);
    assert!(thumb.headers.contains("content-type: image/jpeg"));
    assert!(thumb.body.starts_with(b"\xff\xd8\xff"));
    let bad = send(addr, "GET", "/api/thumb?path=art/unreadable.jpg", "", "").await;
    assert_eq!(bad.status, 415);
    assert_eq!(bad.json()["error"]["code"], "bad_request");
    let h = tokio::time::timeout(std::time::Duration::from_secs(5), async {
        loop {
            let h = send(addr, "GET", "/api/hygiene", "", "").await.json();
            assert_ne!(h["state"], "error");
            if h["state"] == "ready" {
                break h;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    let items = h["format_mismatches"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    let pic = &items[0];
    assert_eq!(pic["path"], "art/pic.png");
    assert_eq!(pic["ext"], "png");
    assert_eq!(pic["detected"], "jpg");
    assert_eq!(
        pic["size"],
        fs::metadata(root.join("art/pic.png")).unwrap().len()
    );
    assert_eq!(pic["zone"], "art");
    assert_eq!(pic["noise"], false);
    assert_eq!(items[1]["noise"], true);
    assert_eq!(
        send(addr, "GET", "/api/overview", "", "").await.json()["health"]["format_mismatches"],
        1
    );
    service.abort();
}
