use super::*;
use crate::refs::resolve::scheme;
static TOKEN: LazyLock<Regex> = LazyLock::new(|| {
    re(
        r#"(?:[a-zA-Z][a-zA-Z0-9+.\-]*://|(?i:mailto|data):)[^\s<>"'`]+|[\pL\pM\pN_./%~@+\-]+(?:[?#][\pL\pM\pN_./%~@+?=&\-]*)?"#,
    )
});
static QUOTED: LazyLock<Regex> = LazyLock::new(|| re(r#"`([^`\s]+)`|"([^"\s]+)"|'([^'\s]+)'"#));
static TEMPLATE: LazyLock<Regex> = LazyLock::new(|| re(r"(?s)`((?:\\.|[^`\\])*)`"));
static PATTERN: LazyLock<Regex> = LazyLock::new(|| {
    re(
        r"[\pL\pM\pN_./%~@+\-]*/[\pL\pM\pN_./%~@+\-]*?(?:\$\{[^}\s]*\}|\{[^}\s]*\}|<[\pL\pM\pN_-]+>|\*+)[\pL\pM\pN_./%~@+*{}<>\-]*",
    )
});
pub(super) fn templates(text: &str, hits: &mut Vec<Hit>, masks: &mut Vec<Range<usize>>) {
    for cap in TEMPLATE.captures_iter(text) {
        let m = cap.get(1).unwrap();
        if let Some((static_part, _)) = m.as_str().split_once("${") {
            masks.push(cap.get(0).unwrap().range());
            if !static_part.contains(char::is_whitespace) && static_part.contains('/') {
                hits.push(Hit {
                    span: m.range(),
                    kind: RefKind::Mention,
                    decoded: None,
                });
            }
        }
    }
}
fn expression(token: &str) -> bool {
    if token.starts_with("/*") {
        return true;
    }
    let Some((left, right)) = token.split_once('*') else {
        return false;
    };
    let operand = |c: char| c.is_alphanumeric() || c == '_';
    left.ends_with(operand)
        && (right.starts_with(operand)
            || right.strip_prefix('.').is_some_and(|n| n.starts_with(|c: char| c.is_ascii_digit())))
}

pub(super) fn collect(text: &str, hits: &mut Vec<Hit>, masks: Vec<Range<usize>>) {
    let mut masks = merge(masks);
    let mut ignored = Vec::new();
    for m in PATTERN.find_iter(text) {
        if !covered(&masks, m.start()) {
            if expression(m.as_str()) {
                ignored.push(m.range());
                continue;
            }
            hits.push(Hit {
                span: m.range(),
                kind: RefKind::Mention,
                decoded: None,
            });
        }
    }
    let mut quoted = Vec::new();
    capture_hits(text, 0, &QUOTED, RefKind::Mention, &mut quoted);
    for h in quoted {
        if !covered(&masks, h.span.start) {
            hits.push(h);
        }
    }
    masks.extend(ignored);
    masks.extend(
        hits.iter()
            .filter(|h| h.kind == RefKind::Mention)
            .map(|h| h.span.clone()),
    );
    let masks = merge(masks);
    for m in TOKEN.find_iter(text) {
        if covered(&masks, m.start()) {
            continue;
        }
        let s = m.as_str().trim_end_matches('.');
        if (!s.contains('/') && !s.contains('.')) || s.is_empty() || scheme(s) {
            continue;
        }
        hits.push(Hit {
            span: m.start()..m.start() + s.len(),
            kind: RefKind::Mention,
            decoded: None,
        });
    }
}
