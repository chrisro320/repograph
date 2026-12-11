use repograph_core::{
    config::{PackChoices, Settings},
    scan::Repo,
    structure::{self, StructureNode},
};
use serde_json::{Value, json};
use std::{fs, path::Path};

fn write(root: &Path, path: &str, content: impl AsRef<[u8]>) {
    let file = root.join(path);
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(file, content).unwrap();
}

fn scan(root: &Path) -> Repo {
    let settings = Settings::load_choosing(root, None, PackChoices::new()).unwrap();
    Repo::scan(root.canonicalize().unwrap(), settings).unwrap()
}

fn root(repo: &Repo, path: &str) -> Value {
    let result = structure::preview(repo, path).unwrap();
    assert!(result.error.is_none(), "{:?}", result.error);
    serde_json::to_value(result.root.unwrap()).unwrap()
}

fn field<'a>(node: &'a Value, key: &str) -> &'a Value {
    node["entries"].as_array().unwrap().iter().find(|entry| entry["key"] == key)
        .map(|entry| &entry["value"]).unwrap()
}

#[test]
fn resolves_indexed_paths_without_leaving_the_repository() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path();
    write(path, "repograph.toml", "[scan]\nexclude = ['private']");
    write(path, "config/settings.JSON", r#"{
        "relative":"same.txt", "fallback":"root.txt", "parent":"../docs", "directory":".",
        "escape":"../../root.txt", "absolute":"/root.txt", "drive":"C:/root.txt",
        "unchecked":"private/hidden.txt", "not_a_glob":"docs/*", "outside_symlink":"config/outside"
    }"#);
    for file in ["config/same.txt", "same.txt", "root.txt", "docs/index.txt", "private/hidden.txt"] {
        write(path, file, "content");
    }
    #[cfg(unix)]
    let _outside = {
        let outside = tempfile::tempdir().unwrap();
        write(outside.path(), "offline.txt", "external");
        std::os::unix::fs::symlink(outside.path(), path.join("config/outside")).unwrap();
        outside
    };
    let node = root(&scan(path), "config/settings.JSON");
    for (key, target) in [("relative", "config/same.txt"), ("fallback", "root.txt"), ("parent", "docs"), ("directory", "config")] {
        assert_eq!(field(&node, key)["paths"], json!([target]), "{key}");
    }
    for key in ["escape", "absolute", "drive", "unchecked", "not_a_glob", "outside_symlink"] {
        assert_eq!(field(&node, key)["paths"], json!([]), "{key}");
    }
}

#[test]
fn json_summary_preserves_numeric_literals_without_rounding() {
    let dir = tempfile::tempdir().unwrap();
    write(dir.path(), "numbers.json", r#"{"numbers":[18446744073709551617,-123.123456789012345678901,1e999]}"#);
    let numbers = root(&scan(dir.path()), "numbers.json");
    let items = &field(&numbers, "numbers")["items"];
    assert_eq!(items, &json!([
        {"kind":"number","value":"18446744073709551617"},
        {"kind":"number","value":"-123.123456789012345678901"},
        {"kind":"number","value":"1e999"}
    ]));
}

#[test]
fn layered_declarations_expand_only_matching_keys_in_matching_files() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path();
    write(path, "packs/path-rules.toml", r#"
[pack]
name = "path-rules"
label = "路徑規則"
description = "摘要使用的相對路徑"

[[structure.paths]]
id = "members"
glob = "**/workspace.toml"
key = "groups.*.paths.*"
base = "old"

[[structure.paths]]
id = "local-files"
glob = "**/workspace.toml"
key = "local.*"
"#);
    write(path, "repograph.toml", r#"
use = ["path-rules"]

[[structure.paths]]
id = "members"
glob = "**/workspace.toml"
key = "groups.*.paths.*"
base = "locations/[new]"
"#);
    let manifest = "local=['*.txt', '../common/*.txt', '../../*']\nignored=['unit-*']\n[groups.first]\npaths=['unit-*', 'unit-*/', '{unit-a,unit-b}']";
    write(path, "config/workspace.toml", manifest);
    write(path, "config/other.toml", manifest);
    for file in ["old/unit-c/file", "locations/[new]/unit-a/file", "locations/[new]/unit-b", "config/here.txt", "common/main.txt"] {
        write(path, file, "content");
    }
    let repo = scan(path);
    let result = root(&repo, "config/workspace.toml");
    let links = &field(field(field(&result, "groups"), "first"), "paths")["items"];
    assert_eq!(links[0]["paths"], json!(["locations/[new]/unit-a", "locations/[new]/unit-b"]));
    assert_eq!(links[1]["paths"], json!(["locations/[new]/unit-a"]));
    assert_eq!(links[2]["paths"], links[0]["paths"]);
    let local = &field(&result, "local")["items"];
    assert_eq!(local[0]["paths"], json!(["config/here.txt"]));
    assert_eq!(local[1]["paths"], json!(["common/main.txt"]));
    assert_eq!(local[2]["paths"], json!([]));
    assert_eq!(field(&result, "ignored")["items"][0]["paths"], json!([]));
    let other = root(&repo, "config/other.toml");
    assert_eq!(field(&other, "local")["items"][0]["paths"], json!([]));
}

#[test]
fn applies_depth_node_byte_and_expansion_caps_with_precise_flags() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path();
    write(path, "repograph.toml", "[[structure.paths]]\nid='matches'\nglob='links.json'\nkey='match'\n");
    write(path, "deep.json", format!("{}0{}", "[".repeat(30), "]".repeat(30)));
    write(path, "wide.json", serde_json::to_vec(&vec![true; 2050]).unwrap());
    write(path, "exact.json", format!("\"{}\"", "a".repeat(512 * 1024 - 2)));
    write(path, "oversized.json", format!("\"{}\"", "a".repeat(512 * 1024 - 1)));
    write(path, "links.json", r#"{"match":"items/*.txt"}"#);
    for i in 0..34 {
        write(path, &format!("items/{i:02}.txt"), "content");
    }
    let repo = scan(path);
    let deep = structure::preview(&repo, "deep.json").unwrap();
    assert!(deep.truncated.depth && !deep.truncated.nodes);
    let mut depth = 0;
    let mut leaf = deep.root.unwrap();
    while let StructureNode::Array { count, mut items } = leaf {
        assert_eq!(count, 1);
        if items.is_empty() { break; }
        depth += 1;
        leaf = items.pop().unwrap();
    }
    assert_eq!(depth, 24);
    let wide = structure::preview(&repo, "wide.json").unwrap();
    assert!(wide.truncated.nodes && !wide.truncated.depth);
    let Some(StructureNode::Array { count, items }) = wide.root else { panic!("expected array") };
    assert_eq!((count, items.len()), (2050, 2047));
    assert!(structure::preview(&repo, "exact.json").unwrap().root.is_some());
    let too_big = structure::preview(&repo, "oversized.json").unwrap();
    assert!(too_big.truncated.input && too_big.root.is_none());
    assert!(too_big.error.unwrap().contains("512 KiB"));
    let expanded = structure::preview(&repo, "links.json").unwrap();
    assert!(expanded.truncated.links);
    let result = serde_json::to_value(expanded.root).unwrap();
    assert_eq!(field(&result, "match")["paths"].as_array().unwrap().len(), 32);
}

#[test]
fn reads_yaml_documents_and_toml_scalars_and_limits_yaml_alias_replay() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path();
    write(path, "settings.YAML", "one: &base [true, 20]\ntwo: *base\n---\n- null\n- 42\n");
    write(path, "settings.toml", "date = 2026-12-08\nanswer = 9007199254740993\n");
    write(path, "too-many-aliases.yml", format!("base: &item 'value'\nitems: [{}*item]\n", "*item, ".repeat(64)));
    let repo = scan(path);
    let docs = root(&repo, "settings.YAML");
    assert_eq!(docs["count"], 2);
    assert_eq!(field(&docs["items"][0], "two")["items"][0], json!({"kind":"boolean","value":true}));
    assert_eq!(docs["items"][1]["items"][0], json!({"kind":"null"}));
    let toml = root(&repo, "settings.toml");
    assert_eq!(field(&toml, "date"), &json!({"kind":"datetime","value":"2026-12-08"}));
    assert_eq!(field(&toml, "answer"), &json!({"kind":"number","value":"9007199254740993"}));
    let budget = structure::preview(&repo, "too-many-aliases.yml").unwrap();
    assert!(budget.truncated.parser && budget.root.is_none());
    assert!(budget.error.unwrap().contains("YAML"));
}

#[test]
fn invalid_structure_declarations_explain_the_problem_in_traditional_chinese() {
    let dir = tempfile::tempdir().unwrap();
    for (rule, message) in [
        ("id='Mixed'\nglob='**/*.toml'\nkey='path'", "只能使用小寫英文"),
        ("id='sample'\nglob='**/*.toml'\nkey='parent..child'", "萬用字元請使用獨立的"),
        ("id='sample'\nglob='**/*.toml'\nkey='path'\nbase='../escape'", "專案內的相對目錄"),
        ("id='sample'\nglob='[invalid'\nkey='path'", "請使用有效的檔案樣式"),
    ] {
        write(dir.path(), "repograph.toml", format!("[[structure.paths]]\n{rule}\n"));
        let error = Settings::load_choosing(dir.path(), None, PackChoices::new()).unwrap_err();
        assert!(format!("{error:#}").contains(message), "{error:#}");
    }
}
