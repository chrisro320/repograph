use anyhow::{Result, ensure};
use std::{collections::HashSet, io::Read, sync::atomic::{AtomicBool, Ordering}};

pub(super) const LIMIT: usize = 16 << 20;
const CHUNK: usize = 8192;

pub(super) fn scan(
    mut input: impl Read,
    missing: &mut HashSet<String>,
    max_name: usize,
    limit: usize,
    cancel: &AtomicBool,
) -> Result<bool> {
    let mut bytes = [0u8; CHUNK + 3];
    let mut tail = 0;
    let mut total = 0;
    let mut token = Vec::new();
    let mut too_long = false;
    let mut found = HashSet::new();
    let finish = |token: &mut Vec<u8>, too_long: &mut bool, found: &mut HashSet<String>| {
        if !*too_long && token.len() >= 4 {
            let word = std::str::from_utf8(token).expect("ASCII identifier");
            if missing.contains(word) && !found.contains(word) { found.insert(word.to_owned()); }
        }
        token.clear();
        *too_long = false;
    };
    loop {
        ensure!(!cancel.load(Ordering::Relaxed), "superseded generation");
        let size = CHUNK.min(limit - total + 1);
        let n = input.read(&mut bytes[tail..tail + size])?;
        if n == 0 {
            if tail != 0 { return Ok(true); }
            finish(&mut token, &mut too_long, &mut found);
            for name in found { missing.remove(&name); }
            return Ok(true);
        }
        total += n;
        if total > limit { return Ok(false); }
        let end = tail + n;
        if bytes[..end].contains(&0) { return Ok(true); }
        let valid = match std::str::from_utf8(&bytes[..end]) {
            Ok(_) => end,
            Err(e) if e.error_len().is_none() => e.valid_up_to(),
            Err(_) => return Ok(true),
        };
        for &b in &bytes[..valid] {
            if b == b'_' || b.is_ascii_alphanumeric() {
                if token.len() < max_name { token.push(b); } else { too_long = true; }
            } else if !token.is_empty() {
                finish(&mut token, &mut too_long, &mut found);
            }
        }
        tail = end - valid;
        bytes.copy_within(valid..end, 0);
    }
}
