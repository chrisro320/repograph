use super::*;
static STYLE: LazyLock<Regex> = LazyLock::new(|| re(r"(?is)<style(?:\s[^>]*)?>(.*?)</style\s*>"));
static CSS: LazyLock<Regex> =
    LazyLock::new(|| re(r#"(?i)\burl\(\s*(?:"([^"]*)"|'([^']*)'|([^\s)'"(]+))\s*\)"#));
pub(super) fn collect(text: &str, embedded: bool, hits: &mut Vec<Hit>) {
    if embedded {
        for cap in STYLE.captures_iter(text) {
            let m = cap.get(1).unwrap();
            capture_hits(m.as_str(), m.start(), &CSS, RefKind::CssUrl, hits);
        }
    } else {
        capture_hits(text, 0, &CSS, RefKind::CssUrl, hits);
    }
}
