use super::*;
static IMPORT: LazyLock<Regex> = LazyLock::new(|| {
    re(
        r#"(?x)\b(?: (?:import|export)\s+(?:type\s+)?(?:[\w$*,\s]+|\{[^}]*\}|[\w$]+\s*,\s*\{[^}]*\})\s*from\s* | import\s* | (?:import|require)\s*\(\s* ) (?:"(\.{1,2}/[^"\r\n]+)"|'(\.{1,2}/[^'\r\n]+)'|`(\.{1,2}/[^`\r\n]+)`)"#,
    )
});
static SCRIPT: LazyLock<Regex> =
    LazyLock::new(|| re(r"(?is)<script(?:\s[^>]*)?>(.*?)</script\s*>"));
pub(super) fn collect(text: &str, embedded: bool, hits: &mut Vec<Hit>) {
    if embedded {
        for cap in SCRIPT.captures_iter(text) {
            let m = cap.get(1).unwrap();
            capture_hits(m.as_str(), m.start(), &IMPORT, RefKind::Import, hits);
        }
    } else {
        capture_hits(text, 0, &IMPORT, RefKind::Import, hits);
    }
}
