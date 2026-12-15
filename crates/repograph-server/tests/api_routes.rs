use std::{collections::BTreeSet, fs, path::Path};

fn normalize_route(raw: &str) -> String {
    let mut out = String::new();
    let mut chars = raw.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '{' {
            for next in chars.by_ref() {
                if next == '}' {
                    break;
                }
            }
            out.push_str("{param}");
        } else {
            out.push(c);
        }
    }
    out
}

fn extract_server_routes(source: &str) -> BTreeSet<String> {
    let mut routes = BTreeSet::new();
    let mut rest = source;
    while let Some(pos) = rest.find(".route(") {
        rest = &rest[pos + 7..];
        if let Some(q1) = rest.find('"') {
            let after = &rest[q1 + 1..];
            if let Some(q2) = after.find('"') {
                let path = &after[..q2];
                if path.starts_with("/api/") {
                    routes.insert(normalize_route(path));
                }
            }
        }
    }
    routes
}

fn extract_fetch_routes(source: &str) -> BTreeSet<String> {
    let mut routes = BTreeSet::new();
    for line in source.lines() {
        for marker in ["read", "request", "url"] {
            let mut rest = line;
            while let Some(pos) = rest.find(marker) {
                let mut after = &rest[pos + marker.len()..];
                if after.starts_with('<') {
                    after = after.find('>').map_or("", |end| &after[end + 1..]);
                }
                let Some(quoted) = after.strip_prefix("('") else {
                    rest = after;
                    continue;
                };
                let Some(end) = quoted.find('\'') else { break };
                let ep = &quoted[..end];
                if !ep.is_empty() {
                    routes.insert(format!("/api/{ep}"));
                }
                rest = &quoted[end + 1..];
            }
        }
        if let Some(pos) = line.find("/api/") {
            let after = &line[pos..];
            let end = after
                .find(['?', '\'', '"', '`', ' ', ')'])
                .unwrap_or(after.len());
            let candidate = &after[..end];
            if !candidate.contains("${") {
                routes.insert(candidate.to_string());
            }
        }
        if line.contains("${plugin(id)}") {
            if line.contains("/enabled") {
                routes.insert("/api/plugins/{param}/enabled".into());
            } else if line.contains("/rollback") {
                routes.insert("/api/plugins/{param}/rollback".into());
            } else if line.contains("/programs/") {
                routes.insert("/api/plugins/{param}/programs/{param}".into());
            }
        } else if line.contains("plugin(id)") && !line.contains("const plugin") {
            routes.insert("/api/plugins/{param}".into());
        }
        if line.contains("`packs/${") {
            routes.insert(if line.contains("/suggestion`") { "/api/packs/{param}/suggestion" } else if line.contains("/copy`") { "/api/packs/{param}/copy" } else { "/api/packs/{param}" }.into());
        }
        if let Some((_, tail)) = line.split_once("`${tool(id)}") {
            let mut suffix = tail.split('`').next().unwrap_or("").to_string();
            while let Some(start) = suffix.find("${") {
                let end = suffix[start..].find('}').map_or(suffix.len(), |end| start + end + 1);
                suffix.replace_range(start..end, "{param}");
            }
            routes.insert(format!("/api/tools/{{param}}{suffix}"));
        } else if line.contains("tool(id)") && !line.contains("const tool") {
            routes.insert("/api/tools/{param}".into());
        }
        if let Some((_, tail)) = line.split_once("`judge/batches/${") && let Some((_, suffix)) = tail.split_once('}') {
            routes.insert(format!("/api/judge/batches/{{param}}{}",suffix.split('`').next().unwrap_or("")));
        }
        if line.contains("plans/${") {
            if line.contains("/apply") {
                routes.insert("/api/plans/{param}/apply".into());
            } else {
                routes.insert("/api/plans/{param}".into());
            }
        }
        if line.contains("tx/${") && line.contains("/undo") {
            routes.insert("/api/tx/{param}/undo".into());
        }
        if line.contains("catalog/planned/${") {
            routes.insert("/api/catalog/planned/{param}".into());
        }
        if line.contains("assistants/${") && line.contains("/sessions") {
            routes.insert("/api/assistants/{param}/sessions".into());
        }
        if line.contains("assistant-sessions/${") {
            if line.contains("/turns") {
                routes.insert("/api/assistant-sessions/{param}/turns".into());
            } else if line.contains("/cancel") {
                routes.insert("/api/assistant-sessions/{param}/cancel".into());
            } else {
                routes.insert("/api/assistant-sessions/{param}".into());
            }
        }
        if line.contains("assistant-topics/${") {
            if line.contains("/restore") {
                routes.insert("/api/assistant-topics/{param}/restore".into());
            } else if line.contains("/messages") {
                routes.insert("/api/assistant-topics/{param}/messages".into());
            } else if line.contains("/images/${") {
                routes.insert("/api/assistant-topics/{param}/images/{param}".into());
            } else if line.contains("/images") {
                routes.insert("/api/assistant-topics/{param}/images".into());
            } else {
                routes.insert("/api/assistant-topics/{param}".into());
            }
        }
        if line.contains("`projects/${") {
            if line.contains("/restore") {
                routes.insert("/api/projects/{param}/restore".into());
            } else {
                routes.insert("/api/projects/{param}".into());
            }
        }
    }
    routes
}

#[test]
fn server_routes_match_frontend_client_or_cli_allowlist() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .parent()
        .unwrap();
    let server_src = ["lib.rs", "workspace.rs"]
        .map(|file| fs::read_to_string(root.join("crates/repograph-server/src").join(file)).unwrap())
        .concat();
    let fetch_src = fs::read_to_string(root.join("web/src/api/fetch.ts")).unwrap();
    let server = extract_server_routes(&server_src);
    let mut client = extract_fetch_routes(&fetch_src);
    for api_only in ["/api/classify/submit", "/api/extracts"] {
        client.insert(api_only.into());
    }
    let missing_in_client: Vec<_> = server.difference(&client).cloned().collect();
    let missing_in_server: Vec<_> = client.difference(&server).cloned().collect();
    assert!(
        missing_in_client.is_empty() && missing_in_server.is_empty(),
        "server-only: {:?}\nclient-only: {:?}",
        missing_in_client,
        missing_in_server
    );
}
