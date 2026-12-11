use std::{fs, net::SocketAddr};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

async fn request(addr: SocketAddr, method: &str, path: &str, host: &str) -> (u16, String) {
    let mut sock = tokio::net::TcpStream::connect(addr).await.unwrap();
    let request = format!(
        "{method} {path} HTTP/1.1\r\nHost: {host}\r\nContent-Type: application/json\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    );
    sock.write_all(request.as_bytes()).await.unwrap();
    let mut bytes = Vec::new();
    sock.read_to_end(&mut bytes).await.unwrap();
    let raw = String::from_utf8(bytes).unwrap();
    let (headers, body) = raw.split_once("\r\n\r\n").unwrap();
    let status = headers.split_whitespace().nth(1).unwrap().parse().unwrap();
    (status, body.to_owned())
}
#[test]
fn actual_loopback_server_enforces_access_and_exposes_directory_evidence() {
    let dir = tempfile::tempdir().unwrap();
    #[cfg(unix)]
    let outside = tempfile::tempdir().unwrap();
    let root = dir.path();
    fs::write(root.join("repograph.toml"), "[project]\nname = 'Art book'\n").unwrap();
    fs::create_dir(root.join("art")).unwrap();
    fs::write(root.join("art/a.png"), "tile").unwrap();
    fs::write(root.join("guide.md"), "[folder](art/)").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(outside.path(), root.join("escape")).unwrap();
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = l.local_addr().unwrap();
            let host = addr.to_string();
            let app = repograph_server::router(root.into(), None, None, addr.port(), true, None).unwrap();
            let job = tokio::spawn(repograph_server::listen(l, app));
            assert_eq!(
                request(addr, "GET", "/api/meta", "untrusted.example")
                    .await
                    .0,
                403
            );
            let (s, b) = request(addr, "GET", "/api/meta", &host).await;
            assert_eq!(s, 200);
            let meta: serde_json::Value = serde_json::from_str(&b).unwrap();
            assert_eq!(meta["read_only"], true);
            assert_eq!(meta["project_name"], "Art book");
            for path in [
                "..%2Fother",
                "%2Fetc%2Fpasswd",
                #[cfg(unix)]
                "escape%2Ffile",
            ] {
                assert_eq!(
                    request(addr, "GET", &format!("/api/refs?path={path}"), &host)
                        .await
                        .0,
                    400,
                    "{path}"
                );
            }
            let (s, b) = request(addr, "GET", "/api/refs?path=art%2Fa.png", &host).await;
            assert_eq!(s, 200);
            let refs: serde_json::Value = serde_json::from_str(&b).unwrap();
            assert_eq!(refs["inbound"][0]["match"], "via_dir");
            assert_eq!(
                request(addr, "PATCH", "/api/catalog/asset?path=art%2Fa.png", &host)
                    .await
                    .0,
                403
            );
            assert_eq!(request(addr, "POST", "/api/rescan", &host).await.0, 200);
            assert_eq!(request(addr, "GET", "/api/hygiene", &host).await.0, 200);
            assert_eq!(request(addr, "GET", "/api/nonexistent", &host).await.0, 404);
            assert!(!root.join(".repograph").exists());
            job.abort();
        });
}
