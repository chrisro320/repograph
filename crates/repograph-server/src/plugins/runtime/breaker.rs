use crate::plugins::{Result, storage};
use crate::error::Fault;
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use std::{fs::{self, File}, io::ErrorKind, path::Path, time::{SystemTime, UNIX_EPOCH}};

#[derive(Default, Deserialize, Serialize)]
struct State { failures: u8, until: u64 }

pub(super) enum Event { Admit, Failure, Success, Reset }

pub(super) fn update(dir: &Path, event: Event) -> Result<()> {
    fs::create_dir_all(dir).map_err(|_| storage())?;
    let lock = File::open(dir).map_err(|_| storage())?;
    lock.lock().map_err(|_| storage())?;
    let path = dir.join("breaker.json");
    let mut state: State = match File::open(&path) {
        Ok(f) => serde_json::from_reader(f).map_err(|_| storage())?,
        Err(e) if e.kind() == ErrorKind::NotFound => State::default(),
        Err(_) => return Err(storage()),
    };
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map_err(|_| storage())?.as_millis() as u64;
    if state.until != 0 && now >= state.until { state = State::default(); }
    match event {
        Event::Admit if state.until > now => return Err(Fault(StatusCode::SERVICE_UNAVAILABLE, "breaker_open", repograph_core::tr!("server.message_156").into())),
        Event::Admit => return Ok(()),
        Event::Failure if state.until == 0 => {
            state.failures += 1;
            if state.failures == 3 { state.until = now + 60_000; }
        }
        Event::Failure => return Ok(()),
        Event::Success | Event::Reset => {
            return match fs::remove_file(path) { Ok(()) => Ok(()), Err(e) if e.kind() == ErrorKind::NotFound => Ok(()), Err(_) => Err(storage()) };
        }
    }
    let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|_| storage())?;
    serde_json::to_writer(&mut tmp, &state).map_err(|_| storage())?;
    tmp.persist(path).map_err(|_| storage())?;
    Ok(())
}
