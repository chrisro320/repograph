use super::*;
static TAG: LazyLock<Regex> =
    LazyLock::new(|| re(r#"(?s)<[A-Za-z][\w.:$-]*(?:[^<>'"]|"[^"]*"|'[^']*')*>"#));
static ATTR: LazyLock<Regex> = LazyLock::new(|| {
    re(
        r#"(?i)\s(?:src|href|poster|data-src)\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*(?:"([^"]*)"|'([^']*)'|`([^`]*)`)\s*\}|([^\s"'=<>`{}]+))"#,
    )
});
pub(super) fn collect(text: &str, hits: &mut Vec<Hit>) {
    for tag in TAG.find_iter(text) {
        capture_hits(tag.as_str(), tag.start(), &ATTR, RefKind::HtmlAttr, hits);
    }
}
