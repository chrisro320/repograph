use std::{fs, path::Path};

#[test]
fn trunk_contains_no_project_workflow_engine_or_platform_names() {
    const TERMS: &[&str] = &[
        "albedo",
        "roughness",
        "metallic",
        "spritesheet",
        "lightmap",
        "turntable",
        "blockout",
        "ternline",
        "godot",
        "steam",
        "vite",
        ".tasks",
        "task.md",
        "field-atlas",
        "station-signal",
        "res://",
        "project.godot",
        "openrouter",
        "openai",
        "anthropic",
        "遊戲",
        "引擎",
        "場景",
        "任務看板",
        "type: 'task'",
    ];
    const WORD_TERMS: &[&str] = &["omp"];
    fn contains_word(haystack: &str, needle: &str) -> bool {
        let bytes = haystack.as_bytes();
        let mut offset = 0;
        while let Some(pos) = haystack[offset..].find(needle) {
            let start = offset + pos;
            let end = start + needle.len();
            let left_ok = start == 0 || !bytes[start - 1].is_ascii_alphanumeric();
            let right_ok = end == bytes.len() || !bytes[end].is_ascii_alphanumeric();
            if left_ok && right_ok {
                return true;
            }
            offset = start + 1;
        }
        false
    }
    fn walk(root: &Path, dir: &Path, fail: &mut Vec<String>) {
        for e in fs::read_dir(dir).unwrap() {
            let e = e.unwrap();
            let p = e.path();
            let n = e.file_name();
            let n = n.to_str().unwrap();
            if p == root.join("web/src/api/mock")
                || n == "tests"
                || n == "tests.rs"
                || n.ends_with("_tests.rs")
                || n.contains(".test.")
            {
                continue;
            }
            if e.file_type().unwrap().is_dir() {
                walk(root, &p, fail);
            } else if e.file_type().unwrap().is_file() {
                let bytes = fs::read(&p).unwrap();
                let text = String::from_utf8_lossy(&bytes);
                let production = text.split("#[cfg(test)]").next().unwrap().to_ascii_lowercase();
                let quoted = |term: &str| production.contains(&format!("\"{term}\""));
                if p.extension().is_some_and(|ext| ext == "rs") {
                    for term in ["node_modules", "__pycache__", ".venv", ".next", ".turbo", ".ds_store"] {
                        if quoted(term) { fail.push(format!("{}: {term}", p.display())); }
                    }
                }
                if p.ends_with("config/infer.rs") || p.ends_with("config/schema.rs") || p.ends_with("config/mod.rs") {
                    for term in ["dist", "build", "out", "tmp", "temp", ".cache", "coverage"] {
                        if quoted(term) { fail.push(format!("{}: {term}", p.display())); }
                    }
                }
                if p.ends_with("config/infer.rs") {
                    for term in ["docs", "doc", "archive", "archive*", "old", "tools", "scripts", "bin", "src", "app", "lib", "packages"] {
                        if quoted(term) { fail.push(format!("{}: {term}", p.display())); }
                    }
                }
                for (i, line) in text.lines().enumerate() {
                    let lower = line.to_ascii_lowercase();
                    for &term in TERMS {
                        if lower.contains(term) {
                            fail.push(format!(
                                "{}:{}: {term}",
                                p.strip_prefix(root).unwrap().display(),
                                i + 1
                            ));
                        }
                    }
                    for &word in WORD_TERMS {
                        if contains_word(&lower, word) {
                            fail.push(format!(
                                "{}:{}: {word}",
                                p.strip_prefix(root).unwrap().display(),
                                i + 1
                            ));
                        }
                    }
                }
            }
        }
    }
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .parent()
        .unwrap();
    let mut fail = Vec::new();
    for e in fs::read_dir(root.join("crates")).unwrap() {
        let src = e.unwrap().path().join("src");
        if src.is_dir() {
            walk(root, &src, &mut fail);
        }
    }
    walk(root, &root.join("web/src"), &mut fail);
    fail.sort();
    assert!(fail.is_empty(), "{}", fail.join("\n"));
}
