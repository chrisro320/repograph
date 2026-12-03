use serde_json::Value;
use std::net::SocketAddr;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
pub(super) struct Reply {
    pub(super) status: u16,
    pub(super) headers: String,
    pub(super) body: Vec<u8>,
}
impl Reply {
    pub(super) fn json(&self) -> Value {
        assert!(self.headers.contains("\r\ncontent-type: application/json"));
        serde_json::from_slice(&self.body).unwrap()
    }
}
pub(super) async fn send(
    addr: SocketAddr,
    verb: &str,
    url: &str,
    headers: &str,
    data: &str,
) -> Reply {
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
