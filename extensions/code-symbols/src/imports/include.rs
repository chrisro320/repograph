use super::project::{ancestors, join, parent, unquote, Project};
use regex::Regex;
use std::{collections::HashMap, fs::File, sync::LazyLock};

#[derive(Default)]
pub struct Includes { configs: HashMap<String, Search> }
#[derive(Default)]
struct Search { dirs: Vec<String>, unknown: bool }
fn cmake(text: &str, base: &str) -> Search {
    static INCLUDE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?is)\b(target_include_directories|include_directories)\s*\(([^)]*)\)").unwrap());
    let mut search = Search::default();
    for captures in INCLUDE.captures_iter(text) {
        let skip = usize::from(captures[1].eq_ignore_ascii_case("target_include_directories"));
        for arg in captures[2].lines().flat_map(|l| l.split('#').next().unwrap().split_whitespace()).skip(skip).map(unquote) {
            if matches!(arg,"PUBLIC"|"PRIVATE"|"INTERFACE"|"SYSTEM"|"BEFORE"|"AFTER") {continue;}
            let arg = arg.strip_prefix("${CMAKE_CURRENT_SOURCE_DIR}/").or_else(|| arg.strip_prefix("${CMAKE_CURRENT_LIST_DIR}/")).unwrap_or(arg);
            if arg.contains('$') || arg.starts_with('/') {search.unknown = true;}
            else if let Some(dir) = join(base,arg) {search.dirs.push(dir);} else {search.unknown = true;}
        }
    }
    search
}
impl Includes {
    pub fn resolve(&mut self, p: &mut Project, root: &File, dir: &str, spec: &str) -> Vec<String> {
        let mut candidates: Vec<_> = ancestors(dir).filter_map(|d| join(d,spec)).collect();
        if candidates.iter().any(|f| p.file(root,f)) {return candidates;}
        let Some(config) = p.nearest(root,dir,&["CMakeLists.txt"]) else {return candidates;};
        let search = self.configs.entry(config.clone()).or_insert_with(|| cmake(p.config(root,&config).as_str().unwrap_or(""),parent(&config)));
        candidates.extend(search.dirs.iter().filter_map(|d| join(d,spec)));
        if search.unknown && !spec.starts_with('.') && !candidates.iter().any(|f| p.file(root,f)) {
            let top = spec.split('/').next().unwrap_or("");
            let local = ancestors(dir).chain(search.dirs.iter().map(String::as_str)).any(|d| join(d,top).is_some_and(|d| p.dir(root,&d)));
            if !local { candidates.clear(); }
        }
        candidates
    }
}
