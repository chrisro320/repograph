use crate::{config::UnitEntryRule, error::conflict};
use anyhow::Result;
use pulldown_cmark::{Event, HeadingLevel, Options, Parser, Tag};
use std::{borrow::Cow, ops::Range};

pub(super) fn field<'a>(line: &'a str, key: &str) -> Option<&'a str> {
    let (k, tail) = line.split_once(':')?;
    if k.trim_end() != key || k.starts_with(char::is_whitespace) {
        return None;
    }
    let v = tail.trim();
    let quote = v.as_bytes().first().copied();
    if matches!(quote, Some(b'\'' | b'"')) {
        let mut i = 1;
        let bytes = v.as_bytes();
        while i < bytes.len() {
            let b = bytes[i];
            i += 1;
            if Some(b) == quote {
                if b == b'\'' && bytes.get(i) == Some(&b'\'') {
                    i += 1;
                    continue;
                }
                return Some(&v[..i]);
            }
            if b == b'\\' && quote == Some(b'"') {
                i += 1;
            }
        }
    }
    let end = v.match_indices('#').find(|(i, _)| {
        *i == 0 || v[..*i].ends_with(char::is_whitespace)
    }).map_or(v.len(), |(i, _)| i);
    Some(v[..end].trim_end())
}

struct Header {
    fields: Range<usize>,
    body: usize,
}
fn header(raw: &str) -> Result<Option<Header>> {
    let text = raw.trim_start_matches('\u{feff}');
    let mut lines = text.split_inclusive('\n');
    let Some(first) = lines.next().filter(|s| s.trim_end() == "---") else {
        return Ok(None);
    };
    let start = raw.len() - text.len() + first.len();
    let mut end = start;
    for line in lines {
        if matches!(line.trim_end(), "---" | "...") {
            return Ok(Some(Header { fields: start..end, body: end + line.len() }));
        }
        end += line.len();
    }
    Err(conflict(crate::tr!("units.frontmatter_end")))
}

pub(super) fn rewrite(bytes: &[u8], status_selector: Option<&str>, rule: &UnitEntryRule) -> Result<Option<Vec<u8>>> {
    let text = std::str::from_utf8(bytes).ok().filter(|s| !s.contains('\0'))
        .ok_or_else(|| conflict(crate::tr!("units.manifest_not_utf8")))?;
    let eol = if text.split_once('\n').is_some_and(|(line, _)| line.ends_with('\r')) { "\r\n" } else { "\n" };
    let bom = text.len() - text.trim_start_matches('\u{feff}').len();
    let head = header(text)?;
    let mut result = Cow::Borrowed(text);
    let mut body_start = head.as_ref().map_or(bom, |h| h.body);
    if let Some(value) = &rule.set_status {
        let key = status_selector.and_then(|s| s.strip_prefix("frontmatter:"))
            .ok_or_else(|| conflict(crate::tr!("units.no_status_field")))?;
        let encoded = if value.chars().all(|c| c.is_alphanumeric() || matches!(c, '_' | '-')) {
            Cow::Borrowed(value.as_str())
        } else {
            Cow::Owned(serde_json::to_string(value)?)
        };
        let (range, replacement) = if let Some(h) = &head {
            let existing = text[h.fields.clone()].lines().rev().find_map(|line| field(line, key));
            if let Some(old) = existing {
                let pos = old.as_ptr() as usize - text.as_ptr() as usize;
                let inserted = if old.is_empty() {
                    let left = if text[..pos].ends_with(':') { " " } else { "" };
                    let right = if text[pos..].starts_with('#') { " " } else { "" };
                    Cow::Owned(format!("{left}{encoded}{right}"))
                } else {
                    encoded
                };
                (pos..pos + old.len(), inserted)
            } else {
                (h.fields.end..h.fields.end, Cow::Owned(format!("{key}: {encoded}{eol}")))
            }
        } else {
            (bom..bom, Cow::Owned(format!("---{eol}{key}: {encoded}{eol}---{eol}")))
        };
        if text[range.clone()] != *replacement {
            body_start = body_start - range.len() + replacement.len();
            result.to_mut().replace_range(range, &replacement);
        }
    }
    if let Some(mark) = &rule.set_checkbox {
        let body = &result[body_start..];
        let mut insert_at = body.len();
        let mut found = None;
        for (event, range) in Parser::new_ext(body, Options::ENABLE_TASKLISTS).into_offset_iter() {
            match event {
                Event::Start(Tag::Heading { level, .. }) if level != HeadingLevel::H1 => {
                    insert_at = insert_at.min(range.start);
                    if mark.intro_only { break; }
                }
                Event::TaskListMarker(checked) if body[range.end..].lines().next().is_some_and(|s| {
                    let label = s.trim();
                    label == mark.label || mark.aliases.iter().any(|alias| alias == label)
                }) && body[..range.start].rsplit('\n').next() == Some("- ") => {
                    found = Some((checked, body_start + range.start + 1));
                    break;
                }
                _ => (),
            }
        }
        let tick = if mark.checked { "x" } else { " " };
        if let Some((checked, pos)) = found {
            if checked != mark.checked {
                result.to_mut().replace_range(pos..pos + 1, tick);
            }
        } else {
            let pos = body_start + insert_at;
            let sep = if pos == bom || result[..pos].ends_with('\n') { "" } else { eol };
            result.to_mut().insert_str(pos, &format!("{sep}- [{tick}] {}{eol}{eol}", mark.label));
        }
    }
    Ok(match result {
        Cow::Borrowed(_) => None,
        Cow::Owned(s) => Some(s.into_bytes()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::UnitCheckbox;
    #[test]
    fn unit_manifest_edits_only_the_named_scalar_and_real_control() {
        let bytes = "\u{feff}---\r\ntitle: 'Keep'\r\nstate: 'a # b'  # keep\r\n---\r\n```\r\n- [ ] Hold\r\n```\r\n\r\n- [ ] Hold\t\r\n\r\n## Criteria\r\n- [ ] Hold\r\n";
        let mut rule = UnitEntryRule {
            move_to: None,
            set_status: Some("idle".into()),
            set_checkbox: Some(UnitCheckbox { label: "Hold".into(), aliases: Vec::new(), checked: true, intro_only: true }),
        };
        let result = rewrite(bytes.as_bytes(), Some("frontmatter:state"), &rule).unwrap().unwrap();
        assert_eq!(String::from_utf8(result).unwrap(), bytes.replace("'a # b'", "idle").replace("[ ] Hold\t", "[x] Hold\t"));
        let legacy = "# Card\n\n## Criteria\n- [ ] Hold\n";
        let result = rewrite(legacy.as_bytes(), Some("frontmatter:state"), &rule).unwrap().unwrap();
        assert_eq!(result, b"---\nstate: idle\n---\n# Card\n\n- [x] Hold\n\n## Criteria\n- [ ] Hold\n");
        rule.set_checkbox.as_mut().unwrap().intro_only = false;
        let section = "---\nstate: # keep\n---\n# Card\n\n## Notes\n- [ ] Hold\n";
        let result = rewrite(section.as_bytes(), Some("frontmatter:state"), &rule).unwrap().unwrap();
        assert_eq!(result, b"---\nstate: idle # keep\n---\n# Card\n\n## Notes\n- [x] Hold\n");
    }

    #[test]
    fn unit_manifest_matches_checkbox_aliases_and_inserts_primary_label() {
        let rule = UnitEntryRule {
            move_to: None,
            set_status: Some("paused".into()),
            set_checkbox: Some(UnitCheckbox {
                label: "Pause".into(),
                aliases: vec!["暫停".into()],
                checked: true,
                intro_only: true,
            }),
        };
        let english = "---\nstatus: active\n---\nRESUME: Next\n\n- [ ] Pause\n\n## Goal\nShip\n";
        let edited_en = String::from_utf8(rewrite(english.as_bytes(), Some("frontmatter:status"), &rule).unwrap().unwrap()).unwrap();
        assert_eq!(edited_en, "---\nstatus: paused\n---\nRESUME: Next\n\n- [x] Pause\n\n## Goal\nShip\n");
        let legacy = "---\nstatus: active\n---\nRESUME: Next\n\n- [ ] 暫停\n\n## 目標\nShip\n";
        let edited_zh = String::from_utf8(rewrite(legacy.as_bytes(), Some("frontmatter:status"), &rule).unwrap().unwrap()).unwrap();
        assert_eq!(edited_zh, "---\nstatus: paused\n---\nRESUME: Next\n\n- [x] 暫停\n\n## 目標\nShip\n");
        let missing = "---\nstatus: active\n---\nRESUME: Next\n\n## Goal\nShip\n";
        let edited_new = String::from_utf8(rewrite(missing.as_bytes(), Some("frontmatter:status"), &rule).unwrap().unwrap()).unwrap();
        assert_eq!(edited_new, "---\nstatus: paused\n---\nRESUME: Next\n\n- [x] Pause\n\n## Goal\nShip\n");
    }
}
