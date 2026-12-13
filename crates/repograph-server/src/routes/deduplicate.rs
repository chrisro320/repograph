use super::{access, catalog::body, validate_repair_inputs};
use crate::{error::{Fault, ok}, state::App};
use axum::{body::Bytes, extract::State, http::StatusCode, response::Response};
use repograph_core::{cleanup::{self, DeduplicateInput}, error::conflict, tr};

pub(crate) async fn apply(State(app): State<App>, b: Bytes) -> Response {
    let response = access(app.clone(), true, move |app, i| {
        if !app.catalog_writable() {
            return Err(Fault(StatusCode::FORBIDDEN, "read_only", tr!("cleanup.read_only").into()).into());
        }
        let input: DeduplicateInput = body(&b)?;
        let view = i.hygiene.view();
        if view.duplicate(&input.keep).is_none_or(|g| g.hash != input.hash || g.noise) {
            return Err(conflict(tr!("cleanup.file_changed", path = input.keep)));
        }
        if !i.extracts.complete() {
            return Err(conflict(tr!("repair.pending")));
        }
        let store = app.catalog(i)?;
        Ok(ok(&cleanup::deduplicate(i, &store, input, |repo| validate_repair_inputs(app, i, repo))?))
    }).await;
    if response.status().is_success() || response.status() == StatusCode::INTERNAL_SERVER_ERROR {
        app.refresh_after_move().await;
    }
    response
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::to_bytes;
    use repograph_core::config::Settings;
    use serde_json::{Value, json};
    use std::{fs, time::Duration};

    #[tokio::test]
    async fn requires_writable_current_evidence_and_refreshes_after_recycling() {
        let project = tempfile::tempdir().unwrap();
        let root = project.path().canonicalize().unwrap();
        fs::create_dir(root.join("lab")).unwrap();
        for path in ["keep.txt", "lab/copy.dat", "untouched.txt"] {
            fs::write(root.join(path), b"duplicate file").unwrap();
        }
        for read_only in [true, false] {
            let settings = Settings::inferred(&root).unwrap();
            let app = App::new(root.clone(), None, None, 0, read_only, &settings, None).unwrap();
            app.start_scan(Some(settings));
            let index = app.ready().await.unwrap();
            let hash = tokio::time::timeout(Duration::from_secs(5), async {
                loop {
                    if let Some(group) = index.hygiene.view().duplicate("keep.txt") {
                        break group.hash.clone();
                    }
                    tokio::task::yield_now().await;
                }
            }).await.unwrap();
            let request = |hash: &str| Bytes::from(json!({
                "hash": hash, "keep": "keep.txt", "paths": ["lab/copy.dat"]
            }).to_string());
            if !read_only {
                let stale = apply(State(app.clone()), request(&"0".repeat(64))).await;
                assert_eq!(stale.status(), StatusCode::CONFLICT);
                assert!(root.join("lab/copy.dat").is_file());
            }
            let response = apply(State(app.clone()), request(&hash)).await;
            if read_only {
                assert_eq!(response.status(), StatusCode::FORBIDDEN);
                assert!(root.join("lab/copy.dat").is_file());
                assert!(!root.join(".repograph/trash").exists());
            } else {
                let status = response.status();
                let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
                let value: Value = serde_json::from_slice(&bytes).unwrap();
                assert_eq!(status, StatusCode::OK, "{value}");
                assert_eq!(value["batch"]["items"][0]["path"], "lab/copy.dat", "{value}");
                assert!(app.current_index().repo.file("lab/copy.dat").is_none());
            }
            assert!(root.join("keep.txt").is_file());
            assert!(root.join("untouched.txt").is_file());
            app.retire().await;
        }
    }
}
