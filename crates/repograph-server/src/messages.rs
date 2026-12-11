use repograph_core::i18n::{self, Locale};
use serde::{Deserialize, Serialize};

pub(crate) const TEXT_CODE: &str = "@repograph-i18n:";

#[derive(Serialize, Deserialize)]
struct MessageCode { key: String, args: Vec<(String, String)> }

fn match_message(template: &str, message: &str) -> Option<(usize, Vec<(String, String)>)> {
    let (mut template, mut message) = (template, message);
    let mut args: Vec<(String, String)> = Vec::new();
    let mut fixed = 0;
    while let Some(start) = template.find('{') {
        let literal = &template[..start];
        fixed += literal.len();
        message = message.strip_prefix(literal)?;
        let after = &template[start + 1..];
        let end = after.find('}')?;
        let name = &after[..end];
        if name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') { return None; }
        template = &after[end + 1..];
        let next = template.split('{').next().unwrap_or("");
        let length = if next.is_empty() {
            if template.is_empty() { message.len() } else { return None }
        } else { message.find(next)? };
        let value = &message[..length];
        if let Some((_, old)) = args.iter().find(|(key, _)| key == name) {
            if old != value { return None; }
        } else { args.push((name.to_owned(), value.to_owned())); }
        message = &message[length..];
    }
    fixed += template.len();
    (fixed > 0 && message == template).then_some((fixed, args))
}

fn find_message(message: &str, locales: &[Locale]) -> Option<MessageCode> {
    locales.iter().flat_map(|locale| i18n::catalog(*locale).iter())
        .filter_map(|(key, template)| match_message(template, message).map(|(fixed, args)| (fixed, key, args)))
        .max_by(|a, b| a.0.cmp(&b.0).then_with(|| b.1.cmp(a.1)))
        .map(|(_, key, args)| MessageCode { key: key.clone(), args })
}

pub(crate) fn store_message(message: &str) -> String {
    let code = find_message(message, &i18n::LOCALES).unwrap_or_else(|| MessageCode {
        key: "server.persisted_detail".into(), args: vec![("detail".into(), message.to_owned())],
    });
    format!("{TEXT_CODE}{}", serde_json::to_string(&code).expect("message code"))
}

pub(crate) fn render_message(message: &str, locale: Locale) -> String {
    let code = message.strip_prefix(TEXT_CODE).and_then(|code| serde_json::from_str::<MessageCode>(code).ok())
        .or_else(|| find_message(message, &[Locale::ZhTw]));
    match code {
        Some(code) => {
            let args: Vec<_> = code.args.iter().map(|(key, value)| (key.as_str(), value.clone())).collect();
            i18n::text_in(locale, &code.key, &args)
        }
        None => message.to_owned(),
    }
}
