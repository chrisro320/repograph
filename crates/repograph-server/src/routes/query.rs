use crate::{error::bad, security::path_guard::safe};
use anyhow::Result;
use repograph_core::scan::Repo;
use serde::Deserialize;
use std::{borrow::Cow, collections::BTreeMap};
#[derive(Deserialize)]
#[serde(transparent)]
pub(crate) struct Params(BTreeMap<String, String>);
impl Params {
    pub(super) fn get(&self, k: &str) -> Option<&str> {
        self.0.get(k).map(String::as_str)
    }
    pub(super) fn required(&self, k: &str) -> Result<&str> {
        self.get(k).ok_or_else(|| bad(repograph_core::tr!("server.missing_parameter", name = k)))
    }
    pub(super) fn path<'a>(&'a self, r: &Repo) -> Result<Cow<'a, str>> {
        safe(r, self.required("path")?)
    }
    pub(super) fn media_path<'a>(&'a self, r: &Repo) -> Result<Cow<'a, str>> {
        let raw = self.required("path")?;
        if r.file(raw).is_some_and(|f| f.is_linked()) {
            r.open_media(raw)?;
            return Ok(Cow::Borrowed(raw));
        }
        safe(r, raw)
    }
    pub(super) fn number(&self, k: &str, default: usize) -> Result<usize> {
        self.get(k).map_or(Ok(default), |v| {
            v.parse().map_err(|_| bad(repograph_core::tr!("server.invalid_parameter", name = k)))
        })
    }
    pub(super) fn flag(&self, k: &str, default: bool) -> Result<bool> {
        match self.get(k) {
            Some("1" | "true") => Ok(true),
            Some("0" | "false") => Ok(false),
            None => Ok(default),
            _ => Err(bad(repograph_core::tr!("server.invalid_parameter", name = k))),
        }
    }
}
