use crate::{error::Fault, plugins::storage};
use anyhow::{Context, Result};
use axum::http::StatusCode;
use repograph_core::{platform::{self, data_dir, private_file_options, replace_file, sync_directory}, thumbs::cache::ensure_outside};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, OpenOptions},
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

pub(crate) const IMAGE_BYTES: usize = 10 << 20;
const TITLE: usize = 60;
const AUTO_TITLE: usize = 40;
const RETAIN_DELETED: Duration = Duration::from_secs(24 * 60 * 60);
const KINDS: [(&str, &str); 4] = [("png", "image/png"), ("jpg", "image/jpeg"), ("webp", "image/webp"), ("gif", "image/gif")];

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Topic {
    pub(crate) id: String,
    pub(crate) plugin: String,
    pub(crate) title: String,
    pub(crate) created: i64,
    pub(crate) updated: i64,
}

pub(crate) struct Topics {
    dir: PathBuf,
    lock: Mutex<()>,
}

fn gone() -> anyhow::Error { Fault(StatusCode::NOT_FOUND, "not_found", repograph_core::tr!("server.message_026").into()).into() }

pub(crate) fn image_kind(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    let ext = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") { "png" }
        else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) { "jpg" }
        else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") { "gif" }
        else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" { "webp" }
        else { return None };
    KINDS.into_iter().find(|(e, _)| *e == ext)
}

pub(crate) fn private_dir(path: &Path) -> Result<()> {
    if path.is_dir() { return Ok(()); }
    let parent = path.parent().ok_or_else(storage)?;
    private_dir(parent)?;
    match platform::private_dir(path) {
        Ok(()) => (),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists && path.is_dir() => (),
        Err(_) => return Err(storage().into()),
    }
    sync_directory(parent).map_err(|_| storage().into())
}

pub(crate) fn private_file(path: &Path, bytes: &[u8]) -> Result<()> {
    let tmp = path.with_extension("tmp");
    let mut file = private_file_options(OpenOptions::new().write(true).create(true).truncate(true)).open(&tmp).map_err(|_| storage())?;
    file.write_all(bytes).and_then(|()| file.sync_all()).map_err(|_| storage())?;
    drop(file);
    replace_file(&tmp, path).and_then(|()| sync_directory(path.parent().expect("private file directory"))).map_err(|_| storage().into())
}

fn now() -> i64 { chrono::Utc::now().timestamp() }

fn expired(path: &Path, at: SystemTime) -> bool {
    fs::metadata(path).and_then(|meta| meta.modified()).ok()
        .and_then(|modified| at.duration_since(modified).ok()).is_some_and(|age| age >= RETAIN_DELETED)
}

fn operation_live(operation: &str, at: SystemTime) -> bool {
    let Ok(id) = Uuid::try_parse(operation) else { return false };
    if id.get_version_num() != 7 { return false; }
    let bytes = id.as_bytes();
    let millis = u64::from_be_bytes([0, 0, bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5]]);
    at.duration_since(UNIX_EPOCH + Duration::from_millis(millis)).is_ok_and(|age| age < RETAIN_DELETED)
}

fn children(path: &Path) -> Result<Option<fs::ReadDir>> {
    match fs::read_dir(path) {
        Ok(entries) => Ok(Some(entries)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err(storage().into()),
    }
}

pub(crate) fn project_dir(root: &Path, feature: &str) -> Result<PathBuf> {
        let root = root.canonicalize()?;
        let data = data_dir().context(repograph_core::tr!("server.message_027"))?;
        let hash = Sha256::digest(root.as_os_str().as_encoded_bytes());
        let name = root.file_name().and_then(|s| s.to_str()).unwrap_or("repo");
        let dir = data.join(feature).join(format!("{name}-{}", hex::encode(&hash[..4])));
        ensure_outside(&root, &dir)?;
        Ok(dir)
}

impl Topics {
    pub(crate) fn new(root: &Path) -> Result<Self> {
        Ok(Self { dir: project_dir(root, "assistant")?, lock: Mutex::default() })
    }

    fn validate_id(id: &str) -> Result<()> {
        let parsed = Uuid::try_parse(id).map_err(|_| gone())?;
        if parsed.simple().to_string() != id { return Err(gone()); }
        Ok(())
    }

    fn path(&self, id: &str) -> Result<PathBuf> {
        Self::validate_id(id)?;
        let path = self.dir.join(id);
        if !path.join("meta.json").is_file() { return Err(gone()); }
        Ok(path)
    }

    fn deleted_path(&self, id: &str, operation: Option<&str>) -> Result<PathBuf> {
        Self::validate_id(id)?;
        if let Some(operation) = operation { Self::validate_id(operation)?; }
        Ok(self.dir.join(".trash").join(id).join(operation.unwrap_or("legacy")))
    }

    fn cancelled_path(&self, id: &str, operation: &str) -> PathBuf {
        self.dir.join(".trash").join(".cancelled").join(id).join(operation)
    }

    fn relocate(&self, from: &Path, to: &Path) -> Result<()> {
        if to.exists() { return Err(storage().into()); }
        fs::rename(from, to).map_err(|_| storage())?;
        sync_directory(from.parent().ok_or_else(storage)?)
            .and_then(|()| sync_directory(to.parent().expect("topic directory")))
            .map_err(|_| storage().into())
    }

    fn read(&self, dir: &Path) -> Result<Topic> {
        Ok(serde_json::from_slice(&fs::read(dir.join("meta.json")).map_err(|_| gone())?).map_err(|_| storage())?)
    }

    fn write(&self, dir: &Path, topic: &Topic) -> Result<()> {
        private_file(&dir.join("meta.json"), &serde_json::to_vec(topic)?)
    }

    fn expire_deleted(&self, at: SystemTime) -> Result<()> {
        let trash = self.dir.join(".trash");
        let cancelled = trash.join(".cancelled");
        let Some(entries) = children(&trash)? else { return Ok(()) };
        for entry in entries {
            let entry = entry.map_err(|_| storage())?;
            let name = entry.file_name();
            let Some(id) = name.to_str() else { continue };
            if Self::validate_id(id).is_err() || !entry.file_type().map_err(|_| storage())?.is_dir() || !expired(&entry.path(), at) { continue; }
            let mut waiting_for_undo = false;
            if let Some(operations) = children(&entry.path())? {
                for operation in operations {
                    let operation = operation.map_err(|_| storage())?;
                    let name = operation.file_name();
                    let Some(name) = name.to_str() else { continue };
                    if Self::validate_id(name).is_err() { continue; }
                    let marker = self.cancelled_path(id, name);
                    if marker.is_file() && !expired(&marker, at) { waiting_for_undo = true; break; }
                }
            }
            if !waiting_for_undo {
                fs::remove_dir_all(entry.path()).map_err(|_| storage())?;
                sync_directory(&trash).map_err(|_| storage())?;
            }
        }
        let Some(topics) = children(&cancelled)? else { return Ok(()) };
        for topic in topics {
            let topic = topic.map_err(|_| storage())?;
            let name = topic.file_name();
            let Some(id) = name.to_str() else { continue };
            if Self::validate_id(id).is_err() || !topic.file_type().map_err(|_| storage())?.is_dir() { continue; }
            if let Some(markers) = children(&topic.path())? {
                for marker in markers {
                    let marker = marker.map_err(|_| storage())?;
                    let name = marker.file_name();
                    let Some(operation) = name.to_str() else { continue };
                    let stem = operation.strip_suffix(".tmp").unwrap_or(operation);
                    if Self::validate_id(stem).is_err() || operation_live(stem, at)
                        || !marker.file_type().map_err(|_| storage())?.is_file() || !expired(&marker.path(), at) { continue; }
                    fs::remove_file(marker.path()).map_err(|_| storage())?;
                    sync_directory(&topic.path()).map_err(|_| storage())?;
                }
            }
            if children(&topic.path())?.is_some_and(|mut entries| entries.next().is_none()) {
                fs::remove_dir(topic.path()).map_err(|_| storage())?;
                sync_directory(&cancelled).map_err(|_| storage())?;
            }
        }
        Ok(())
    }

    pub(crate) fn list(&self) -> Result<Vec<Topic>> {
        self.list_at(SystemTime::now())
    }

    fn list_at(&self, at: SystemTime) -> Result<Vec<Topic>> {
        let _guard = self.lock.lock().expect("assistant topics");
        self.expire_deleted(at)?;
        let entries = match fs::read_dir(&self.dir) {
            Ok(entries) => entries,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(_) => return Err(storage().into()),
        };
        let mut topics: Vec<Topic> = entries.flatten()
            .filter_map(|entry| entry.file_name().to_str().and_then(|id| self.path(id).ok()))
            .filter_map(|dir| self.read(&dir).ok())
            .collect();
        topics.sort_by(|a, b| b.updated.cmp(&a.updated).then_with(|| b.created.cmp(&a.created)));
        Ok(topics)
    }

    pub(crate) fn get(&self, id: &str) -> Result<Topic> {
        self.read(&self.path(id)?)
    }

    pub(crate) fn create(&self, plugin: &str) -> Result<Topic> {
        let _guard = self.lock.lock().expect("assistant topics");
        let id = Uuid::new_v4().simple().to_string();
        let dir = self.dir.join(&id);
        for path in [dir.join("images"), dir.join("work/tmp")] { private_dir(&path)?; }
        let at = now();
        let topic = Topic { id, plugin: plugin.to_owned(), title: String::new(), created: at, updated: at };
        self.write(&dir, &topic)?;
        Ok(topic)
    }

    pub(crate) fn rename(&self, id: &str, title: &str) -> Result<Topic> {
        let title = title.trim();
        if title.is_empty() || title.chars().count() > TITLE || title.chars().any(char::is_control) {
            return Err(crate::error::bad(repograph_core::tr!("server.message_028", TITLE = TITLE)));
        }
        let _guard = self.lock.lock().expect("assistant topics");
        let dir = self.path(id)?;
        let mut topic = self.read(&dir)?;
        topic.title = title.to_owned();
        self.write(&dir, &topic)?;
        Ok(topic)
    }

    pub(crate) fn deletable(&self, id: &str, operation: Option<&str>) -> Result<bool> {
        let _guard = self.lock.lock().expect("assistant topics");
        self.deleted_path(id, operation)?;
        if operation.is_some_and(|op| self.cancelled_path(id, op).is_file()) { return Ok(false); }
        if operation.is_some_and(|op| !operation_live(op, SystemTime::now())) { return Err(gone()); }
        self.path(id)?;
        Ok(true)
    }

    pub(crate) fn delete(&self, id: &str, operation: Option<&str>) -> Result<bool> {
        let _guard = self.lock.lock().expect("assistant topics");
        let deleted = self.deleted_path(id, operation)?;
        if operation.is_some_and(|op| self.cancelled_path(id, op).is_file()) { return Ok(false); }
        if operation.is_some_and(|op| !operation_live(op, SystemTime::now())) { return Err(gone()); }
        let dir = self.path(id)?;
        private_dir(deleted.parent().ok_or_else(storage)?)?;
        self.relocate(&dir, &deleted)?;
        Ok(true)
    }

    pub(crate) fn restore(&self, id: &str, operation: Option<&str>) -> Result<()> {
        let _guard = self.lock.lock().expect("assistant topics");
        let deleted = self.deleted_path(id, operation)?;
        let active = self.dir.join(id);
        let stored = deleted.join("meta.json").is_file();
        let present = active.join("meta.json").is_file();
        if !stored && !present { return Err(gone()); }
        if stored && active.exists() { return Err(storage().into()); }
        if let Some(operation) = operation.filter(|op| stored || operation_live(op, SystemTime::now())) {
            let cancelled = self.cancelled_path(id, operation);
            private_dir(cancelled.parent().ok_or_else(storage)?)?;
            if stored || !cancelled.is_file() { private_file(&cancelled, &[])?; }
        }
        if stored { self.relocate(&deleted, &active)?; }
        Ok(())
    }

    pub(crate) fn work(&self, id: &str) -> Result<PathBuf> {
        let work = self.path(id)?.join("work");
        private_dir(&work.join("tmp"))?;
        Ok(work)
    }

    pub(crate) fn save_image(&self, id: &str, bytes: &[u8]) -> Result<String> {
        let (ext, _) = image_kind(bytes).ok_or_else(|| Fault(StatusCode::UNSUPPORTED_MEDIA_TYPE, "bad_request", repograph_core::tr!("server.message_029").into()))?;
        if bytes.len() > IMAGE_BYTES { return Err(Fault(StatusCode::PAYLOAD_TOO_LARGE, "quota_exceeded", repograph_core::tr!("server.message_030").into()).into()); }
        let images = self.path(id)?.join("images");
        private_dir(&images)?;
        let name = format!("{}.{ext}", Uuid::new_v4().simple());
        private_file(&images.join(&name), bytes)?;
        Ok(name)
    }

    pub(crate) fn image(&self, id: &str, name: &str) -> Result<(PathBuf, &'static str)> {
        let missing = || -> anyhow::Error { Fault(StatusCode::NOT_FOUND, "not_found", repograph_core::tr!("server.message_031").into()).into() };
        let (stem, ext) = name.split_once('.').ok_or_else(missing)?;
        let (_, mime) = KINDS.into_iter().find(|(e, _)| *e == ext).ok_or_else(missing)?;
        if Uuid::try_parse(stem).ok().map(|u| u.simple().to_string()).as_deref() != Some(stem) { return Err(missing()); }
        let path = self.path(id)?.join("images").join(name);
        if !path.is_file() { return Err(missing()); }
        Ok((path, mime))
    }

    pub(crate) fn append(&self, id: &str, record: &Value, title: Option<&str>) -> Result<()> {
        let _guard = self.lock.lock().expect("assistant topics");
        let dir = self.path(id)?;
        let mut line = serde_json::to_vec(record)?;
        line.push(b'\n');
        let path = dir.join("transcript.jsonl");
        let mut file = private_file_options(OpenOptions::new().append(true).create(true)).open(&path).map_err(|_| storage())?;
        file.write_all(&line).map_err(|_| storage())?;
        #[cfg(unix)]
        file.sync_data().map_err(|_| storage())?;
        #[cfg(windows)]
        OpenOptions::new().write(true).open(path).and_then(|file| file.sync_data()).map_err(|_| storage())?;
        let mut topic = self.read(&dir)?;
        topic.updated = now();
        if let Some(text) = title.filter(|_| topic.title.is_empty()) {
            let first = text.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or_default();
            let mut auto: String = first.chars().filter(|c| !c.is_control()).take(AUTO_TITLE).collect();
            if first.chars().count() > AUTO_TITLE { auto.push('…'); }
            topic.title = auto;
        }
        self.write(&dir, &topic)
    }

    pub(crate) fn transcript(&self, id: &str) -> Result<Vec<Value>> {
        let dir = self.path(id)?;
        let file = match fs::File::open(dir.join("transcript.jsonl")) {
            Ok(file) => file,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(_) => return Err(storage().into()),
        };
        Ok(BufReader::new(file).lines().map_while(Result::ok).filter_map(|line| serde_json::from_str(&line).ok()).collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn topics(t: &tempfile::TempDir) -> Topics {
        Topics { dir: t.path().join("assistant"), lock: Mutex::default() }
    }

    fn operation(at: SystemTime) -> String {
        let mut bytes = *Uuid::new_v4().as_bytes();
        let millis = at.duration_since(UNIX_EPOCH).unwrap().as_millis() as u64;
        bytes[..6].copy_from_slice(&millis.to_be_bytes()[2..]);
        bytes[6] = (bytes[6] & 15) | 0x70;
        Uuid::from_bytes(bytes).simple().to_string()
    }

    #[test]
    fn topics_persist_titles_transcripts_and_images_and_reject_foreign_ids() {
        let t = tempfile::tempdir().unwrap();
        let store = topics(&t);
        assert!(store.list().unwrap().is_empty());
        let first = store.create("pi").unwrap();
        let second = store.create("pi").unwrap();
        store.append(&first.id, &json!({"role": "user", "text": "第一行問題\n第二行"}), Some("  第一行問題\n第二行")).unwrap();
        store.append(&first.id, &json!({"role": "assistant", "text": "答"}), None).unwrap();
        assert_eq!(store.get(&first.id).unwrap().title, "第一行問題");
        assert_eq!(store.transcript(&first.id).unwrap().len(), 2);
        let mut log = OpenOptions::new().append(true).open(store.dir.join(&first.id).join("transcript.jsonl")).unwrap();
        log.write_all(b"{\"role\":\"assist").unwrap();
        assert_eq!(store.transcript(&first.id).unwrap().len(), 2);
        assert_eq!(store.rename(&second.id, " 角色立繪 ").unwrap().title, "角色立繪");
        assert!(store.rename(&second.id, "a\nb").is_err());
        let png = b"\x89PNG\r\n\x1a\nrest";
        let name = store.save_image(&first.id, png).unwrap();
        let (path, mime) = store.image(&first.id, &name).unwrap();
        assert_eq!((fs::read(path).unwrap(), mime), (png.to_vec(), "image/png"));
        assert!(store.save_image(&first.id, b"<svg/>").is_err());
        for bad in ["../meta.json", "x.png", &name.replace(".png", ".exe")] { assert!(store.image(&first.id, bad).is_err()); }
        for bad in ["..", "not-a-uuid", &first.id.to_uppercase(), &Uuid::new_v4().hyphenated().to_string()] { assert!(store.get(bad).is_err()); }
        assert!(store.delete(&second.id, None).unwrap());
        assert!(store.get(&second.id).is_err());
        assert_eq!(store.list().unwrap().iter().map(|t| t.id.as_str()).collect::<Vec<_>>(), [first.id.as_str()]);
        assert!(store.work(&first.id).unwrap().join("tmp").is_dir());
    }

    #[test]
    fn deleted_topics_restore_transcripts_and_images_after_reopening() {
        let t = tempfile::tempdir().unwrap();
        let store = topics(&t);
        let topic = store.create("pi").unwrap();
        let record = json!({"role": "user", "text": "question"});
        store.append(&topic.id, &record, Some("question")).unwrap();
        let png = b"\x89PNG\r\n\x1a\nimage";
        let image = store.save_image(&topic.id, png).unwrap();
        let operation = operation(SystemTime::now());

        assert!(store.delete(&topic.id, Some(&operation)).unwrap());
        assert!(store.get(&topic.id).is_err());
        assert!(store.transcript(&topic.id).is_err());
        assert!(store.image(&topic.id, &image).is_err());
        assert!(store.list().unwrap().is_empty());

        let reopened = topics(&t);
        reopened.restore(&topic.id, Some(&operation)).unwrap();
        reopened.restore(&topic.id, Some(&operation)).unwrap();
        assert_eq!(reopened.get(&topic.id).unwrap().title, "question");
        assert_eq!(reopened.transcript(&topic.id).unwrap(), [record]);
        assert_eq!(fs::read(reopened.image(&topic.id, &image).unwrap().0).unwrap(), png);
        assert_eq!(reopened.list().unwrap().len(), 1);
    }

    #[test]
    fn undo_cancels_late_deletes_without_reviving_a_later_deletion() {
        let t = tempfile::tempdir().unwrap();
        let store = topics(&t);
        let topic = store.create("pi").unwrap();
        let first = operation(SystemTime::now());
        let second = operation(SystemTime::now());

        store.restore(&topic.id, Some(&first)).unwrap();
        assert!(!store.deletable(&topic.id, Some(&first)).unwrap());
        assert!(!store.delete(&topic.id, Some(&first)).unwrap());
        assert!(store.get(&topic.id).is_ok());
        assert!(store.deletable(&topic.id, Some(&second)).unwrap());
        assert!(store.delete(&topic.id, Some(&second)).unwrap());
        assert!(!store.deletable(&topic.id, Some(&first)).unwrap());
        assert!(!store.delete(&topic.id, Some(&first)).unwrap());
        assert!(store.restore(&topic.id, Some(&first)).is_err());
        assert!(store.get(&topic.id).is_err());
        store.restore(&topic.id, Some(&second)).unwrap();
        assert!(store.get(&topic.id).is_ok());
        for invalid in ["..", "INVALID", &Uuid::new_v4().hyphenated().to_string()] {
            assert!(store.delete(&topic.id, Some(invalid)).is_err());
            assert!(store.restore(&topic.id, Some(invalid)).is_err());
            assert!(store.restore(invalid, Some(&first)).is_err());
        }
    }

    #[test]
    fn listing_expires_old_deleted_topics_and_cancellation_markers() {
        let t = tempfile::tempdir().unwrap();
        let store = topics(&t);
        let deleted = store.create("pi").unwrap();
        let legacy = store.create("pi").unwrap();
        let restored = store.create("pi").unwrap();
        let pending = store.create("pi").unwrap();
        let live = store.create("pi").unwrap();
        let current = operation(SystemTime::now());
        let old = operation(SystemTime::now() - RETAIN_DELETED - Duration::from_secs(1));
        let previous_client = Uuid::new_v4().simple().to_string();
        let pending_operation = operation(SystemTime::now());
        store.append(&deleted.id, &json!({"role": "user", "text": "question"}), Some("question")).unwrap();
        let image = store.save_image(&deleted.id, b"\x89PNG\r\n\x1a\nimage").unwrap();
        assert!(store.delete(&deleted.id, Some(&current)).unwrap());
        assert!(store.delete(&legacy.id, None).unwrap());
        assert!(store.delete(&pending.id, Some(&pending_operation)).unwrap());

        let old_marker = store.cancelled_path(&restored.id, &old);
        private_dir(old_marker.parent().unwrap()).unwrap();
        private_file(&old_marker, &[]).unwrap();
        let previous_marker = store.cancelled_path(&restored.id, &previous_client);
        private_file(&previous_marker, &[]).unwrap();
        let stale_temporary = old_marker.with_extension("tmp");
        fs::write(&stale_temporary, []).unwrap();
        let pending_marker = store.cancelled_path(&pending.id, &pending_operation);
        private_dir(pending_marker.parent().unwrap()).unwrap();
        private_file(&pending_marker, &[]).unwrap();

        let base = SystemTime::now() + Duration::from_secs(1);
        let before = base + RETAIN_DELETED - Duration::from_secs(3);
        let after = base + RETAIN_DELETED + Duration::from_secs(3);
        assert!(operation_live(&current, before));
        assert!(!operation_live(&current, after));
        fs::OpenOptions::new().write(true).open(&pending_marker).unwrap()
            .set_modified(after - Duration::from_secs(60)).unwrap();

        assert_eq!(store.list_at(before).unwrap().len(), 2);
        assert!(store.deleted_path(&deleted.id, Some(&current)).unwrap().join("images").join(image).is_file());
        assert!(store.deleted_path(&legacy.id, None).unwrap().is_dir());
        assert!(old_marker.is_file());
        assert!(previous_marker.is_file());
        assert!(stale_temporary.is_file());

        let listed = store.list_at(after).unwrap();
        assert_eq!(listed.len(), 2);
        assert!(listed.iter().any(|topic| topic.id == live.id));
        assert!(listed.iter().any(|topic| topic.id == restored.id));
        assert!(!store.deleted_path(&deleted.id, Some(&current)).unwrap().exists());
        assert!(!store.deleted_path(&legacy.id, None).unwrap().exists());
        assert!(!old_marker.exists());
        assert!(!previous_marker.exists());
        assert!(!stale_temporary.exists());
        assert!(store.deleted_path(&pending.id, Some(&pending_operation)).unwrap().is_dir());
        assert!(pending_marker.is_file());
        assert!(store.deletable(&restored.id, Some(&old)).is_err());
        assert!(store.deletable(&restored.id, Some(&previous_client)).is_err());
        assert!(store.get(&restored.id).is_ok());

        store.list_at(after + RETAIN_DELETED).unwrap();
        assert!(!store.deleted_path(&pending.id, Some(&pending_operation)).unwrap().exists());
        assert!(!pending_marker.exists());
    }
}
