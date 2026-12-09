use repograph_core::{config::Settings, index::Index, refs::extracted::{Contribution, Contributions, Origin}, search};
use serde_json::json;
use std::{fs, path::Path, sync::Arc, time::{Duration, Instant}};

fn put(root: &Path, path: &str, body: impl AsRef<[u8]>) {
    let path = root.join(path);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, body).unwrap();
}
fn index(root: &Path) -> Index {
    Index::build(root.into(), Settings::load(root, None).unwrap()).unwrap()
}
fn deadline() -> Instant { Instant::now() + Duration::from_secs(3) }

#[test]
fn paths_prefer_a_visible_basename_and_keep_hidden_cjk_matches() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "repograph.toml", "[scan]\ngitignore=false\nnoise_dirs=['quiet']");
    put(root, ".gitignore", "omit/\n");
    for path in ["公開/星空清單", "星/空/清單", "quiet/星空", "omit/星空"] { put(root, path, ""); }
    let i = index(root);
    let hits: Vec<_> = i.paths.search(&i.repo, "星空", 50).into_iter().map(|h| (h.path, h.hidden)).collect();
    assert_eq!(hits, [("公開/星空清單", false), ("星/空/清單", false), ("omit/星空", true), ("quiet/星空", true)]);
}

fn plugin(id: &str, path: &str, name: &str, text: &str) -> (String, Arc<Contribution>) {
    let extracted = serde_json::from_value(json!({"facets":{}, "symbols":[{"name":name,"kind":"item","scope":"box","line":12}],"text_excerpt":text})).unwrap();
    (id.to_owned(), Arc::new(Contribution { origin: Arc::new(Origin { plugin_id: id.into(), revision: "rev-1".into() }), files: [(path.into(), extracted)].into() }))
}

#[test]
fn publication_updates_declarations_and_keeps_each_extractors_line_coordinates() {
    let dir = tempfile::tempdir().unwrap();
    put(dir.path(), "data.bin", [0, 7]);
    let i = index(dir.path());
    let contributions: Contributions = [plugin("first", "data.bin", "EchoFirst", "\nmatch"), plugin("second", "data.bin", "EchoNext", "\n\nmatch")].into();
    let next = i.with_contributions(contributions);
    assert!(i.symbols.search("ech", 6).is_empty());
    let hits = next.symbols.search("ECN", 6);
    assert_eq!(hits.len(), 1);
    let h = &hits[0];
    assert_eq!((h.path, h.origin.plugin_id.as_str(), h.origin.revision.as_str(), h.symbol.name.as_str(), h.symbol.kind.as_deref(), h.symbol.scope.as_deref(), h.symbol.line.unwrap().get()),
        ("data.bin", "second", "rev-1", "EchoNext", Some("item"), Some("box"), 12));
    let (text, partial) = search::content(&next.repo, &next.contributions, "match", false, 5, deadline());
    assert!(!partial);
    assert_eq!(text.iter().map(|h| (h.excerpt, h.line)).collect::<Vec<_>>(), [(Some("first"), 2), (Some("second"), 3)]);
    let removed = next.with_contributions(Default::default());
    assert!(removed.symbols.search("ECN", 6).is_empty());
}

#[test]
fn literal_hits_preserve_utf16_positions_and_respect_snapshot_limits() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "repograph.toml", "[scan]\nnoise_dirs=['quiet']");
    put(root, "lines", "header\n🧭É.x é.X\nÉax");
    put(root, "quiet/card", "é.x");
    put(root, "binary", "\0é.x");
    put(root, "large", format!("é.x{}", "x".repeat(512 * 1024)));
    put(root, "private", "-----BEGIN PRIVATE KEY-----\né.x");
    let i = index(root);
    let search = |noise, limit, until| search::content(&i.repo, &i.contributions, "é.x", noise, limit, until);
    let (hits, partial) = search(false, 50, deadline());
    assert!(!partial);
    assert_eq!(hits.len(), 1);
    let h = &hits[0];
    assert_eq!((h.path, h.line, h.column, h.snippet.as_str(), &h.ranges[..]), ("lines", 2, 3, "🧭É.x é.X", &[[2,5],[6,9]][..]));
    let (including, partial) = search(true, 8, deadline());
    assert!(!partial);
    assert_eq!(including.iter().map(|h| h.path).collect::<Vec<_>>(), ["lines", "quiet/card"]);
    let (limited, partial) = search(true, 1, deadline());
    assert_eq!(limited.len(), 1);
    assert!(partial);
    let (expired, partial) = search(true, 50, Instant::now());
    assert!(expired.is_empty() && partial);
}

#[test]
fn oversized_requests_cannot_expand_the_result_or_snippet_budget() {
    let dir = tempfile::tempdir().unwrap();
    let line = format!("{}MATCH{}\n", "遠".repeat(200), "外".repeat(200));
    put(dir.path(), "many", line.repeat(80));
    let i = index(dir.path());
    let (hits, partial) = search::content(&i.repo, &i.contributions, "match", false, usize::MAX, deadline());
    assert!(partial);
    assert_eq!(hits.len(), 50);
    for hit in hits {
        assert_eq!(hit.column, 201);
        assert_eq!(hit.snippet, format!("{}MATCH{}", "遠".repeat(32), "外".repeat(72)));
        assert_eq!(hit.ranges, [[32, 37]]);
    }
}

#[test]
fn unicode_terms_split_across_scripts_and_keep_only_the_first_twelve() {
    use search::terms::split;
    assert_eq!(split("🧭素材分類API2 查分類 かな カナ 한글 ΑΒ A １"), [
        "素材", "材分", "分類", "素材分類", "api2", "查分", "查分類", "かな", "カナ", "한글", "αβ",
    ]);
    assert_eq!(split("素材分類怎麼做？"), ["素材", "材分", "分類", "類怎", "怎麼", "麼做"]);
    assert_eq!(split("素材素材あア한"), ["素材", "材素", "材あ", "あア", "ア한"]);
    assert_eq!(split("スーパー"), ["スー", "ーパ", "パー", "スーパー"]);
    assert_eq!(split("aa aa ab ac ad ae af ag ah ai aj ak al am"), [
        "aa", "ab", "ac", "ad", "ae", "af", "ag", "ah", "ai", "aj", "ak", "al",
    ]);
}

#[test]
fn term_search_weights_rare_substrings_once_per_item_and_preserves_ties() {
    use search::terms::{Kind, search};
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "a-common.txt", "COMMON common\ncommon");
    put(root, "b-common.txt", "common");
    put(root, "folder/RARE.txt", "Rare");
    put(root, "z-common-rare.txt", "🧭common rare");
    put(root, "data.bin", [0]);
    let i = index(root).with_contributions([
        plugin("first", "a-common.txt", "Other", "COMMON"),
        plugin("second", "data.bin", "rareSymbol", "unused"),
    ].into());
    let r = search(&i, "COMMON RARE", Kind::All, false, 50, deadline());
    assert_eq!(r.files.into_iter().map(|hit| hit.path).collect::<Vec<_>>(), ["z-common-rare.txt", "folder/RARE.txt", "a-common.txt", "b-common.txt"]);
    assert_eq!(r.symbols.into_iter().map(|hit| hit.symbol.name.as_str()).collect::<Vec<_>>(), ["Other", "rareSymbol"]);
    assert_eq!(r.text.into_iter().map(|hit| (hit.path, hit.excerpt, hit.line)).collect::<Vec<_>>(), [
        ("z-common-rare.txt", None, 1), ("folder/RARE.txt", None, 1),
        ("a-common.txt", None, 1), ("a-common.txt", None, 2), ("a-common.txt", Some("first"), 1), ("b-common.txt", None, 1),
    ]);
    assert!(!r.partial);
}

#[test]
fn term_ranges_cover_overlapping_matches_and_limits_keep_the_best_visible_text() {
    use search::terms::{Kind, search};
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "repograph.toml", "[scan]\nnoise_dirs=['quiet']");
    put(root, "a-common", "分類\n".repeat(60));
    put(root, "z-needle", "🧭素材分類 分類 哈哈哈");
    put(root, "quiet/excluded", "素材分類");
    put(root, "secret", "-----BEGIN PRIVATE KEY-----\n素材分類");
    let i = index(root);
    let ask = |limit, until| search(&i, "素材分類 哈哈", Kind::Text, false, limit, until);
    let first = ask(1, deadline());
    assert!(first.partial);
    let hit = &first.text[0];
    assert_eq!((hit.path, hit.column, &hit.ranges[..]), ("z-needle", 3, &[[2, 6], [7, 9], [10, 13]][..]));
    let max = ask(usize::MAX, deadline());
    assert!(max.partial);
    assert_eq!(max.text.len(), 50);
    assert_eq!(max.text.last().map(|hit| (hit.path, hit.line)), Some(("a-common", 49)));
    let expired = ask(50, Instant::now());
    assert!(expired.text.is_empty() && expired.partial);
}
