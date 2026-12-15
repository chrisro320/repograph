mod common;
use common::send;
use image::{ImageBuffer, Rgba};
use std::fs;

#[test]
fn full_render_route_keeps_original_dimensions_and_thumbnail_fallbacks() {
    let root = tempfile::tempdir().unwrap();
    let catalog = tempfile::tempdir().unwrap();
    let cat = catalog.path().join("catalog.json");
    ImageBuffer::from_pixel(1100, 2, Rgba([2u8, 30, 80, 90]))
        .save(root.path().join("wide.tga")).unwrap();
    let mut psd = b"8BPS".to_vec();
    psd.extend_from_slice(&1u16.to_be_bytes());
    psd.extend_from_slice(&[0; 6]);
    psd.extend_from_slice(&3u16.to_be_bytes());
    psd.extend_from_slice(&2u32.to_be_bytes());
    psd.extend_from_slice(&2u32.to_be_bytes());
    psd.extend_from_slice(&8u16.to_be_bytes());
    psd.extend_from_slice(&3u16.to_be_bytes());
    psd.extend_from_slice(&[0; 14]);
    psd.extend_from_slice(&[220, 220, 220, 220, 70, 70, 70, 70, 10, 10, 10, 10]);
    fs::write(root.path().join("image.psd"), psd).unwrap();
    tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = repograph_server::router(root.path().into(), None, Some(&cat), addr.port(), false, None).unwrap();
        let server = tokio::spawn(repograph_server::listen(listener, app));
        let thumbnail = send(addr, "GET", "/api/thumb?path=wide.tga&w=1024&v=1", "", "").await;
        let full = send(addr, "GET", "/api/thumb?path=wide.tga&w=1024&v=1&full=1", "", "").await;
        assert_eq!(thumbnail.status, 200);
        assert_eq!(full.status, 200);
        assert_eq!(image::load_from_memory(&thumbnail.body).unwrap().width(), 1024);
        let full_image = image::load_from_memory(&full.body).unwrap().to_rgba8();
        assert_eq!(full_image.dimensions(), (1100, 2));
        assert_eq!(full_image.get_pixel(0, 0).0, [2, 30, 80, 90]);
        assert!(full.headers.contains("content-type: image/webp"));
        let photoshop = send(addr, "GET", "/api/thumb?path=image.psd&full=1&v=1", "", "").await;
        assert_eq!(photoshop.status, 200);
        assert_eq!(image::load_from_memory(&photoshop.body).unwrap().width(), 2);
        let invalid = send(addr, "GET", "/api/thumb?path=wide.tga&full=bad", "", "").await;
        assert_eq!(invalid.status, 400);
        assert_eq!(invalid.json()["error"]["code"], "bad_request");
        server.abort();
    });
}
