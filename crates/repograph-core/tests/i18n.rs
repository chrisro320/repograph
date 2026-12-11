use repograph_core::i18n::{LOCALES, Locale, catalog, placeholders};
use std::{
    collections::BTreeSet,
    fs,
    path::{Path, PathBuf},
};

const PENDING: &[&str] = &[
    "crates/repograph-core/src/access.rs",
    "crates/repograph-core/src/catalog/metadata.rs",
    "crates/repograph-core/src/catalog/ops.rs",
    "crates/repograph-core/src/catalog/store.rs",
    "crates/repograph-core/src/catalog/store/history.rs",
    "crates/repograph-core/src/cleanup/plan.rs",
    "crates/repograph-core/src/cleanup/protection.rs",
    "crates/repograph-core/src/cleanup/store.rs",
    "crates/repograph-core/src/cleanup/trash.rs",
    "crates/repograph-core/src/cleanup/tx/files.rs",
    "crates/repograph-core/src/cleanup/tx/mod.rs",
    "crates/repograph-core/src/cleanup/tx/prepare.rs",
    "crates/repograph-core/src/cleanup/tx/wal.rs",
    "crates/repograph-core/src/config/choices.rs",
    "crates/repograph-core/src/config/detect.rs",
    "crates/repograph-core/src/config/files.rs",
    "crates/repograph-core/src/config/layers.rs",
    "crates/repograph-core/src/config/load.rs",
    "crates/repograph-core/src/config/packs.rs",
    "crates/repograph-core/src/config/schema.rs",
    "crates/repograph-core/src/config/validate.rs",
    "crates/repograph-core/src/context/focus.rs",
    "crates/repograph-core/src/drift/paths.rs",
    "crates/repograph-core/src/git/blob.rs",
    "crates/repograph-core/src/git/diff.rs",
    "crates/repograph-core/src/git/runner.rs",
    "crates/repograph-core/src/graph/impact.rs",
    "crates/repograph-core/src/manage.rs",
    "crates/repograph-core/src/manage/rehome.rs",
    "crates/repograph-core/src/plugins/exec.rs",
    "crates/repograph-core/src/plugins/legacy.rs",
    "crates/repograph-core/src/plugins/manifest.rs",
    "crates/repograph-core/src/plugins/mod.rs",
    "crates/repograph-core/src/plugins/package.rs",
    "crates/repograph-core/src/plugins/sections.rs",
    "crates/repograph-core/src/scan/content.rs",
    "crates/repograph-core/src/scan/mod.rs",
    "crates/repograph-core/src/sets/candidates.rs",
    "crates/repograph-core/src/sets/edit.rs",
    "crates/repograph-core/src/sets/folders.rs",
    "crates/repograph-core/src/sets/roles.rs",
    "crates/repograph-core/src/sets/visual.rs",
    "crates/repograph-core/src/structure.rs",
    "crates/repograph-core/src/thumbs/mod.rs",
    "crates/repograph-core/src/thumbs/poster.rs",
    "crates/repograph-core/src/units.rs",
    "crates/repograph-core/src/units/manifest_edit.rs",
    "crates/repograph-core/src/units/movement.rs",
    "crates/repograph-server/src/extracts.rs",
    "crates/repograph-server/src/judge.rs",
    "crates/repograph-server/src/panels.rs",
    "crates/repograph-server/src/plugins/mod.rs",
    "crates/repograph-server/src/plugins/process.rs",
    "crates/repograph-server/src/plugins/protocol.rs",
    "crates/repograph-server/src/plugins/runtime/action.rs",
    "crates/repograph-server/src/plugins/runtime/breaker.rs",
    "crates/repograph-server/src/plugins/runtime/mod.rs",
    "crates/repograph-server/src/plugins/runtime/sandbox.rs",
    "crates/repograph-server/src/plugins/runtime/session.rs",
    "crates/repograph-server/src/previews.rs",
    "crates/repograph-server/src/projects.rs",
    "crates/repograph-server/src/routes/assistant.rs",
    "crates/repograph-server/src/routes/changes.rs",
    "crates/repograph-server/src/routes/classification.rs",
    "crates/repograph-server/src/routes/cleanup.rs",
    "crates/repograph-server/src/routes/commit_notes.rs",
    "crates/repograph-server/src/routes/drift.rs",
    "crates/repograph-server/src/routes/files.rs",
    "crates/repograph-server/src/routes/judging/batch.rs",
    "crates/repograph-server/src/routes/judging/disputes.rs",
    "crates/repograph-server/src/routes/judging/drafts.rs",
    "crates/repograph-server/src/routes/judging/mod.rs",
    "crates/repograph-server/src/routes/manage.rs",
    "crates/repograph-server/src/routes/plugins.rs",
    "crates/repograph-server/src/routes/refs.rs",
    "crates/repograph-server/src/routes/search.rs",
    "crates/repograph-server/src/routes/sets.rs",
    "crates/repograph-server/src/routes/tools/mod.rs",
    "crates/repograph-server/src/security/read_only.rs",
    "crates/repograph-server/src/state.rs",
    "crates/repograph-server/src/state/impacts.rs",
    "crates/repograph-server/src/state/watcher.rs",
    "crates/repograph-server/src/topics.rs",
    "crates/repograph-server/src/workspace.rs",
    "crates/repograph/src/cli/args.rs",
    "crates/repograph/src/cli/cleanup.rs",
    "crates/repograph/src/cli/drift.rs",
    "crates/repograph/src/cli/extensions.rs",
    "crates/repograph/src/main.rs",
];

const LANGUAGE_AWARE: &[(&str, &str)] = &[];

fn workspace() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..").canonicalize().expect("workspace root")
}

fn sources() -> Vec<PathBuf> {
    fn walk(dir: &Path, out: &mut Vec<PathBuf>) {
        for entry in fs::read_dir(dir).expect("readable source dir") {
            let path = entry.expect("dir entry").path();
            if path.is_dir() {
                if path.file_name().is_some_and(|n| n == "tests") {
                    continue;
                }
                walk(&path, out);
            } else if path.extension().is_some_and(|e| e == "rs") {
                out.push(path);
            }
        }
    }
    let root = workspace();
    let mut out = Vec::new();
    for krate in ["repograph-core", "repograph-server", "repograph"] {
        walk(&root.join("crates").join(krate).join("src"), &mut out);
    }
    out.sort();
    out
}

fn relative(path: &Path) -> String {
    path.strip_prefix(workspace()).expect("inside workspace").to_string_lossy().replace('\\', "/")
}

fn production_lines(text: &str) -> Vec<(usize, &str)> {
    let lines: Vec<&str> = text.lines().collect();
    let mut out = Vec::new();
    let mut index = 0;
    while index < lines.len() {
        let line = lines[index];
        if line.trim() == "#[cfg(test)]" {
            let next = lines[index + 1..].iter().find(|l| !l.trim().is_empty()).map(|l| l.trim_start());
            if next.is_some_and(|l| l.starts_with("mod ") || l.starts_with("pub mod ") || l.starts_with("pub(crate) mod ")) {
                break;
            }
        }
        out.push((index + 1, line));
        index += 1;
    }
    out
}

fn is_test_file(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path);
    name == "tests.rs" || name.ends_with("_tests.rs") || name.ends_with("_test.rs")
}

fn han(text: &str) -> bool {
    text.chars().any(|c| matches!(c as u32, 0x3400..=0x4DBF | 0x4E00..=0x9FFF | 0xF900..=0xFAFF | 0x20000..=0x2FA1F))
}

#[test]
fn every_locale_has_the_same_keys_and_placeholders() {
    let reference = catalog(Locale::ZhTw);
    for locale in LOCALES {
        let messages = catalog(locale);
        let missing: BTreeSet<_> = reference.keys().filter(|k| !messages.contains_key(*k)).collect();
        let extra: BTreeSet<_> = messages.keys().filter(|k| !reference.contains_key(*k)).collect();
        assert!(missing.is_empty() && extra.is_empty(), "{}: missing {missing:?}, extra {extra:?}", locale.tag());
        for (key, text) in messages {
            assert!(!text.trim().is_empty(), "{}: {key} is empty", locale.tag());
            assert_eq!(placeholders(text), placeholders(&reference[key]), "{}: placeholders differ for {key}", locale.tag());
        }
    }
}

#[test]
fn english_messages_contain_no_chinese() {
    let leaks: Vec<_> = catalog(Locale::En).iter().filter(|(_, text)| han(text)).map(|(key, _)| key.clone()).collect();
    assert!(leaks.is_empty(), "{leaks:?}");
}

#[test]
fn chinese_messages_use_the_right_script() {
    let traditional_only = "們個這為與開關設選項類資畫錄圖號頁檔標籤題處啟儲讀寫刪載專際話說請讓還從進執認確樣單層級鍵盤顯齊對應變動務體經過時間會來將數據檢視雜舊種價優錯誤線連結鏈";
    let simplified_only = "们个这为与开关设选项类资画录图号页标签题处启储读写删载专际话说请让还从进执认确样单层级键盘显齐对应变动务体经过时间会来将数据检视杂旧种价优错误线连结链";
    for (locale, forbidden) in [(Locale::ZhCn, traditional_only), (Locale::ZhTw, simplified_only)] {
        let leaks: Vec<_> = catalog(locale)
            .iter()
            .filter(|(_, text)| text.chars().any(|c| forbidden.contains(c)))
            .map(|(key, text)| format!("{key}: {text}"))
            .collect();
        assert!(leaks.is_empty(), "{}: {leaks:?}", locale.tag());
    }
}

#[test]
fn every_used_key_exists() {
    let messages = catalog(Locale::ZhTw);
    let mut unknown = Vec::new();
    for path in sources() {
        let text = fs::read_to_string(&path).expect("utf-8 source");
        for (number, line) in text.lines().enumerate() {
            let mut rest = line;
            while let Some(start) = rest.find("tr!(\"") {
                let boundary = rest[..start].chars().next_back().is_none_or(|c| !(c.is_alphanumeric() || c == '_'));
                let after = &rest[start + 5..];
                let Some(end) = after.find('"') else { break };
                let key = &after[..end];
                if boundary && !messages.contains_key(key) {
                    unknown.push(format!("{}:{}: {key}", relative(&path), number + 1));
                }
                rest = &after[end..];
            }
        }
    }
    assert!(unknown.is_empty(), "{unknown:#?}");
}

#[test]
fn rust_sources_have_no_hard_coded_chinese() {
    let mut leaks = Vec::new();
    for path in sources() {
        let rel = relative(&path);
        if is_test_file(&rel) || PENDING.iter().any(|prefix| rel.starts_with(prefix)) {
            continue;
        }
        let text = fs::read_to_string(&path).expect("utf-8 source");
        for (number, line) in production_lines(&text) {
            if han(line) && !LANGUAGE_AWARE.iter().any(|(file, snippet)| *file == rel && line.contains(snippet)) {
                leaks.push(format!("{rel}:{number}: {}", line.trim()));
            }
        }
    }
    assert!(leaks.is_empty(), "{leaks:#?}");
}
