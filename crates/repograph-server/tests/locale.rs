mod common;

use common::send;
use repograph_core::i18n::{Locale, text_in};

#[test]
fn locale_cookie_localizes_server_errors() {
    let root = tempfile::tempdir().unwrap();
    tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = repograph_server::router(root.path().to_owned(), None, None, addr.port(), false, None).unwrap();
        let server = tokio::spawn(repograph_server::listen(listener, app));
        let reply = send(addr, "GET", "/api/search?q=test&kind=unknown", "Cookie: repograph-locale=en\r\n", "").await;
        assert_eq!(reply.status, 400);
        assert_eq!(reply.json()["error"]["message"], text_in(Locale::En, "server.message_058", &[]));
        let reply = send(addr, "GET", "/api/search?q=test&kind=unknown", "", "").await;
        assert_eq!(reply.status, 400);
        assert_eq!(reply.json()["error"]["message"], text_in(Locale::ZhTw, "server.message_058", &[]));
        server.abort();
    });
}
