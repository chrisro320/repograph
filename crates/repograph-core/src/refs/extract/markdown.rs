use super::*;
use pulldown_cmark::{CodeBlockKind, Event, LinkType, Parser, Tag};
use std::collections::BTreeMap;
fn md_dest(text: &str, range: Range<usize>, definition: bool, dest: &str) -> Option<Range<usize>> {
    if let Some(start) = (dest.as_ptr() as usize).checked_sub(text.as_ptr() as usize)
        && start >= range.start
        && start <= range.end
        && dest.len() <= range.end - start
    {
        return Some(start..start + dest.len());
    }
    let s = &text[range.clone()];
    let bytes = s.as_bytes();
    let mut depth = 0usize;
    let mut i = usize::from(s.starts_with('!'));
    let mut ticks = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' if ticks == 0 => i += 2,
            b'`' => {
                let n = bytes[i..].iter().take_while(|&&b| b == b'`').count();
                ticks = if ticks == n {
                    0
                } else if ticks == 0 {
                    n
                } else {
                    ticks
                };
                i += n;
            }
            b'[' if ticks == 0 => {
                depth += 1;
                i += 1;
            }
            b']' if ticks == 0 => {
                depth = depth.saturating_sub(1);
                i += 1;
                if depth == 0 && bytes.get(i) == Some(if definition { &b':' } else { &b'(' }) {
                    i += 1;
                    break;
                }
            }
            _ => i += 1,
        }
    }
    while bytes.get(i).is_some_and(u8::is_ascii_whitespace) {
        i += 1;
    }
    let angle = bytes.get(i) == Some(&b'<');
    i += usize::from(angle);
    let start = i;
    let mut parens = 0usize;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' if i + 1 < bytes.len() && bytes[i + 1].is_ascii_punctuation() => i += 2,
            b'>' if angle => break,
            b'(' if !angle => {
                parens += 1;
                i += 1;
            }
            b')' if !angle && parens == 0 => break,
            b')' if !angle => {
                parens -= 1;
                i += 1;
            }
            b if !angle && b.is_ascii_whitespace() => break,
            _ => i += 1,
        }
    }
    (start <= bytes.len()).then_some(range.start + start..range.start + i)
}

pub(crate) fn inline_link(text: &str, dest: usize) -> Option<(Range<usize>, Range<usize>)> {
    for (event, range) in Parser::new(text).into_offset_iter() {
        let Event::Start(Tag::Link { link_type: LinkType::Inline, dest_url, .. }) = event else { continue };
        if md_dest(text, range.clone(), false, &dest_url).map(|span| span.start) != Some(dest) { continue; }
        let close = range.start + text[range.start..dest].rfind("](")?;
        let between = &text[close + 2..dest];
        let tight = between.trim_start().strip_suffix('<').unwrap_or(between.trim_start()).is_empty();
        return (text.as_bytes()[range.start] == b'[' && tight && text[..range.end].ends_with(')'))
            .then_some((range.start..range.start + 1, close..range.end));
    }
    None
}

pub(super) fn collect(
    text: &str,
    hits: &mut Vec<Hit>,
    masks: &mut Vec<Range<usize>>,
    fences: &mut Vec<Range<usize>>,
) {
    let mut parser = Parser::new(text).into_offset_iter();
    let mut defs = BTreeMap::new();
    for (_, def) in parser.reference_definitions().iter() {
        if let Some(span) = md_dest(text, def.span.clone(), true, &def.dest) {
            defs.insert(def.span.start, hits.len());
            masks.push(def.span.clone());
            hits.push(Hit {
                decoded: (text[span.clone()] != *def.dest).then(|| def.dest.to_string()),
                span,
                kind: RefKind::MdLink,
            });
        }
    }
    while let Some((event, range)) = parser.next() {
        let (ty, dest, id, kind) = match event {
            Event::Start(Tag::CodeBlock(CodeBlockKind::Fenced(_))) => {
                fences.push(range);
                continue;
            }
            Event::Start(Tag::Link {
                link_type,
                dest_url,
                id,
                ..
            }) => (link_type, dest_url, id, RefKind::MdLink),
            Event::Start(Tag::Image {
                link_type,
                dest_url,
                id,
                ..
            }) => (link_type, dest_url, id, RefKind::MdImage),
            _ => continue,
        };
        masks.push(range.clone());
        if ty == LinkType::Inline {
            if let Some(span) = md_dest(text, range, false, &dest) {
                hits.push(Hit {
                    decoded: (text[span.clone()] != *dest).then(|| dest.to_string()),
                    span,
                    kind,
                });
            }
        } else if kind == RefKind::MdImage
            && let Some(def) = parser.reference_definitions().get(&id)
            && let Some(&i) = defs.get(&def.span.start)
        {
            hits[i].kind = RefKind::MdImage;
        }
    }
}
