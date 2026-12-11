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
};
use uuid::Uuid;

pub(crate) const IMAGE_BYTES: usize = 10 << 20;
const TITLE: usize = 60;
const AUTO_TITLE: usize = 40;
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

    fn path(&self, id: &str) -> Result<PathBuf> {
        let parsed = Uuid::try_parse(id).map_err(|_| gone())?;
        if parsed.simple().to_string() != id { return Err(gone()); }
        let path = self.dir.join(id);
        if !path.join("meta.json").is_file() { return Err(gone()); }
        Ok(path)
    }

    fn read(&self, dir: &Path) -> Result<Topic> {
        Ok(serde_json::from_slice(&fs::read(dir.join("meta.json")).map_err(|_| gone())?).map_err(|_| storage())?)
    }

    fn write(&self, dir: &Path, topic: &Topic) -> Result<()> {
        private_file(&dir.join("meta.json"), &serde_json::to_vec(topic)?)
    }

    pub(crate) fn list(&self) -> Result<Vec<Topic>> {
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

    pub(crate) fn delete(&self, id: &str) -> Result<()> {
        let _guard = self.lock.lock().expect("assistant topics");
        let dir = self.path(id)?;
        fs::remove_dir_all(dir).map_err(|_| storage().into())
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
        store.delete(&second.id).unwrap();
        assert!(store.get(&second.id).is_err());
        assert_eq!(store.list().unwrap().iter().map(|t| t.id.as_str()).collect::<Vec<_>>(), [first.id.as_str()]);
        assert!(store.work(&first.id).unwrap().join("tmp").is_dir());
    }
}
