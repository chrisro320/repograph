use std::{fs, path::Path};

fn scan_rust(text: &str) -> Option<(usize, &'static str)> {
    let bytes = text.as_bytes();
    let mut i = 0;
    let mut line = 1usize;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'\n' {
            line += 1;
            i += 1;
            continue;
        }
        if b == b'r' || (b == b'b' && i + 1 < bytes.len() && bytes[i + 1] == b'r') {
            let start = if b == b'b' { i + 2 } else { i + 1 };
            let mut hashes = 0usize;
            while start + hashes < bytes.len() && bytes[start + hashes] == b'#' {
                hashes += 1;
            }
            if start + hashes < bytes.len() && bytes[start + hashes] == b'"' {
                let prev_ident = i > 0
                    && (bytes[i - 1].is_ascii_alphanumeric() || bytes[i - 1] == b'_');
                if !prev_ident {
                    i = start + hashes + 1;
                    while i < bytes.len() {
                        if bytes[i] == b'\n' {
                            line += 1;
                            i += 1;
                            continue;
                        }
                        if bytes[i] == b'"' {
                            let mut h = 0usize;
                            while h < hashes
                                && i + 1 + h < bytes.len()
                                && bytes[i + 1 + h] == b'#'
                            {
                                h += 1;
                            }
                            if h == hashes {
                                i += 1 + hashes;
                                break;
                            }
                        }
                        i += 1;
                    }
                    continue;
                }
            }
        }
        if b == b'"' {
            i += 1;
            while i < bytes.len() {
                if bytes[i] == b'\n' {
                    line += 1;
                    i += 1;
                } else if bytes[i] == b'\\' {
                    i += 2;
                } else if bytes[i] == b'"' {
                    i += 1;
                    break;
                } else {
                    i += 1;
                }
            }
            continue;
        }
        if b == b'\'' {
            if i + 2 < bytes.len() && bytes[i + 1] == b'\\' {
                let mut j = i + 2;
                while j < bytes.len() && j < i + 12 && bytes[j] != b'\n' {
                    if bytes[j] == b'\'' {
                        i = j + 1;
                        break;
                    }
                    j += 1;
                }
                if i == j + 1 {
                    continue;
                }
            } else if i + 2 < bytes.len() && bytes[i + 2] == b'\'' && bytes[i + 1] != b'\n' {
                i += 3;
                continue;
            }
        }
        if b == b'/' && i + 1 < bytes.len() {
            if bytes[i + 1] == b'/' {
                return Some((line, "//"));
            }
            if bytes[i + 1] == b'*' {
                return Some((line, "/*"));
            }
        }
        i += 1;
    }
    None
}

fn scan_js(text: &str) -> Option<(usize, &'static str)> {
    let bytes = text.as_bytes();
    let mut i = 0;
    let mut line = 1usize;
    if bytes.starts_with(b"#!") {
        while i < bytes.len() && bytes[i] != b'\n' {
            i += 1;
        }
    }
    let mut prev_sig = b';';
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'\n' {
            line += 1;
            i += 1;
            continue;
        }
        if b == b'"' || b == b'\'' || b == b'`' {
            let quote = b;
            i += 1;
            while i < bytes.len() {
                if bytes[i] == b'\n' {
                    line += 1;
                    i += 1;
                } else if bytes[i] == b'\\' {
                    i += 2;
                } else if bytes[i] == quote {
                    i += 1;
                    break;
                } else {
                    i += 1;
                }
            }
            prev_sig = quote;
            continue;
        }
        if b == b'/' && i + 1 < bytes.len() {
            if bytes[i + 1] == b'/' {
                return Some((line, "//"));
            }
            if bytes[i + 1] == b'*' {
                return Some((line, "/*"));
            }
            let regex_ok = matches!(
                prev_sig,
                b'(' | b'[' | b'{' | b',' | b';' | b':' | b'=' | b'!' | b'?' | b'&' | b'|' | b'^' | b'~' | b'+' | b'-' | b'*' | b'%' | b'<' | b'>' | b'\n'
            );
            if regex_ok {
                let mut j = i + 1;
                let mut in_class = false;
                let mut closed = false;
                while j < bytes.len() && bytes[j] != b'\n' {
                    if bytes[j] == b'\\' {
                        j += 2;
                        continue;
                    }
                    if bytes[j] == b'[' {
                        in_class = true;
                    } else if bytes[j] == b']' {
                        in_class = false;
                    } else if bytes[j] == b'/' && !in_class {
                        closed = true;
                        j += 1;
                        break;
                    }
                    j += 1;
                }
                if closed {
                    i = j;
                    prev_sig = b'/';
                    continue;
                }
            }
        }
        if !b.is_ascii_whitespace() {
            prev_sig = b;
        }
        i += 1;
    }
    None
}

fn scan_css(text: &str) -> Option<(usize, &'static str)> {
    let bytes = text.as_bytes();
    let mut i = 0;
    let mut line = 1usize;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'\n' {
            line += 1;
            i += 1;
            continue;
        }
        if b == b'"' || b == b'\'' {
            let q = b;
            i += 1;
            while i < bytes.len() {
                if bytes[i] == b'\n' {
                    line += 1;
                    i += 1;
                } else if bytes[i] == b'\\' {
                    i += 2;
                } else if bytes[i] == q {
                    i += 1;
                    break;
                } else {
                    i += 1;
                }
            }
            continue;
        }
        if b == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'*' {
            return Some((line, "/*"));
        }
        i += 1;
    }
    None
}

fn scan_toml(text: &str) -> Option<(usize, &'static str)> {
    let bytes = text.as_bytes();
    let mut i = 0;
    let mut line = 1usize;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'\n' {
            line += 1;
            i += 1;
            continue;
        }
        if bytes[i..].starts_with(b"\"\"\"") {
            i += 3;
            while i < bytes.len() {
                if bytes[i] == b'\n' {
                    line += 1;
                    i += 1;
                } else if bytes[i] == b'\\' {
                    i += 2;
                } else if bytes[i..].starts_with(b"\"\"\"") {
                    i += 3;
                    break;
                } else {
                    i += 1;
                }
            }
            continue;
        }
        if bytes[i..].starts_with(b"'''") {
            i += 3;
            while i < bytes.len() {
                if bytes[i] == b'\n' {
                    line += 1;
                    i += 1;
                } else if bytes[i..].starts_with(b"'''") {
                    i += 3;
                    break;
                } else {
                    i += 1;
                }
            }
            continue;
        }
        if b == b'"' {
            i += 1;
            while i < bytes.len() && bytes[i] != b'\n' {
                if bytes[i] == b'\\' {
                    i += 2;
                } else if bytes[i] == b'"' {
                    i += 1;
                    break;
                } else {
                    i += 1;
                }
            }
            continue;
        }
        if b == b'\'' {
            i += 1;
            while i < bytes.len() && bytes[i] != b'\n' {
                if bytes[i] == b'\'' {
                    i += 1;
                    break;
                }
                i += 1;
            }
            continue;
        }
        if b == b'#' {
            return Some((line, "#"));
        }
        i += 1;
    }
    None
}

fn scan_shell(text: &str) -> Option<(usize, &'static str)> {
    for (idx, raw) in text.lines().enumerate() {
        if idx == 0 && raw.starts_with("#!") {
            continue;
        }
        let trimmed = raw.trim_start();
        if trimmed.starts_with('#') {
            return Some((idx + 1, "#"));
        }
    }
    None
}

fn scan_html(text: &str) -> Option<(usize, &'static str)> {
    for (idx, raw) in text.lines().enumerate() {
        if raw.contains("<!--") {
            return Some((idx + 1, "<!--"));
        }
    }
    None
}

fn walk(root: &Path, dir: &Path, fail: &mut Vec<String>) {
    if !dir.is_dir() {
        return;
    }
    for entry in fs::read_dir(dir).unwrap() {
        let entry = entry.unwrap();
        let path = entry.path();
        let name = entry.file_name();
        let name = name.to_str().unwrap_or("");
        if matches!(
            name,
            "node_modules" | "target" | "dist" | "out" | "resources" | "icons" | ".git"
        ) {
            continue;
        }
        let ft = entry.file_type().unwrap();
        if ft.is_dir() {
            walk(root, &path, fail);
            continue;
        }
        if !ft.is_file() {
            continue;
        }
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
        let hit = match ext {
            "rs" => fs::read_to_string(&path).ok().and_then(|s| scan_rust(&s)),
            "js" | "mjs" | "cjs" | "ts" | "tsx" => {
                fs::read_to_string(&path).ok().and_then(|s| scan_js(&s))
            }
            "css" => fs::read_to_string(&path).ok().and_then(|s| scan_css(&s)),
            "toml" => fs::read_to_string(&path).ok().and_then(|s| scan_toml(&s)),
            "sh" => fs::read_to_string(&path).ok().and_then(|s| scan_shell(&s)),
            "html" => fs::read_to_string(&path).ok().and_then(|s| scan_html(&s)),
            _ => None,
        };
        if let Some((line, kind)) = hit {
            fail.push(format!(
                "{}:{line}: comment ({kind})",
                path.strip_prefix(root).unwrap().display()
            ));
        }
    }
}

#[test]
fn source_files_contain_no_comments() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .parent()
        .unwrap();
    let mut fail = Vec::new();
    for dir in ["crates", "packs", "runners", "desktop"] {
        walk(root, &root.join(dir), &mut fail);
    }
    fail.sort();
    assert!(fail.is_empty(), "{}", fail.join("\n"));
}
