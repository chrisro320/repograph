use crate::{
    api::{AgentPolicy, FileKind, GitFileState, RefEvidence, RefKind, TargetType, ZoneRole},
    paths::normalize,
    refs::index::RefIndex,
    scan::Repo,
};
use anyhow::Result;
use serde::Serialize;
use std::collections::BTreeSet;

pub mod focus;

pub const MAX_PATHS: usize = 64;
const OUTBOUND: usize = 20;

#[derive(Serialize)]
pub struct ContextPacket<'a> {
    pub version: u8,
    pub project: Project<'a>,
    pub items: Vec<Item<'a>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub focus: Vec<focus::FocusView>,
    pub truncated: bool,
}

#[derive(Serialize)]
pub struct Project<'a> {
    pub name: &'a str,
    pub description: &'a str,
    pub key_docs: &'a [String],
    pub zones: Vec<ZoneView<'a>>,
    pub files: usize,
}

#[derive(Serialize)]
pub struct ZoneView<'a> {
    pub id: &'a str,
    pub label: &'a str,
    pub role: ZoneRole,
    pub agent_policy: AgentPolicy,
    pub paths: &'a [String],
    pub description: &'a str,
}

#[derive(Serialize)]
pub struct Item<'a> {
    pub path: String,
    #[serde(rename = "type")]
    pub ty: TargetType,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<FileKind>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub zone: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub git: Option<GitFileState>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<usize>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub private_key: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub files: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub inbound: Option<RefEvidence>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outbound: Option<Outbound<'a>>,
}

#[derive(Serialize)]
pub struct Outbound<'a> {
    pub total: usize,
    pub refs: Vec<OutRef<'a>>,
}

#[derive(Serialize)]
pub struct OutRef<'a> {
    pub target: &'a str,
    pub line: usize,
    pub kind: &'a RefKind,
    pub broken: bool,
}

fn item<'a>(repo: &'a Repo, refs: &'a RefIndex, path: String) -> Item<'a> {
    let mut item = Item { path, ty: TargetType::Missing, bytes: None, kind: None, zone: None, git: None, width: None, height: None, private_key: false, files: None, inbound: None, outbound: None };
    if let Some(f) = repo.file(&item.path) {
        let out = refs.outbound_file(&item.path);
        item.ty = TargetType::File;
        item.bytes = Some(f.size);
        item.kind = Some(f.kind);
        item.zone = repo.zone(f.zone).map(|(id, _)| id);
        item.git = f.git;
        item.width = f.width;
        item.height = f.height;
        item.private_key = f.private_key;
        item.inbound = Some(crate::cleanup::evidence(repo, refs, &item.path));
        item.outbound = Some(Outbound {
            total: out.len(),
            refs: out.iter().take(OUTBOUND).map(|r| OutRef { target: r.target.as_deref().unwrap_or(&r.raw), line: r.line, kind: &r.kind, broken: r.broken }).collect(),
        });
    } else if let Some(d) = repo.dirs.get(item.path.as_str()) {
        item.ty = TargetType::Dir;
        item.bytes = Some(d.bytes);
        item.files = Some(d.files);
        item.zone = repo.settings.config.owner(&item.path).and_then(|(i, _)| repo.zone(Some(i))).map(|(id, _)| id);
    }
    item
}

pub fn packet<'a>(repo: &'a Repo, refs: &'a RefIndex, paths: &[String]) -> Result<ContextPacket<'a>> {
    let mut seen = BTreeSet::new();
    let mut wanted = Vec::with_capacity(paths.len().min(MAX_PATHS));
    for raw in paths {
        let path = normalize(raw)?.into_owned();
        if !path.is_empty() && seen.insert(path.clone()) { wanted.push(path); }
    }
    let truncated = wanted.len() > MAX_PATHS;
    wanted.truncate(MAX_PATHS);
    let config = &repo.settings.config;
    let name = if config.project.name.trim().is_empty() { repo.root.file_name().and_then(|n| n.to_str()).unwrap_or("") } else { &config.project.name };
    Ok(ContextPacket {
        version: 1,
        project: Project {
            name,
            description: &config.project.description,
            key_docs: &config.project.key_docs,
            zones: config.zones.iter().map(|(id, z)| ZoneView { id, label: z.label.get(), role: z.role, agent_policy: z.agent_policy, paths: &z.paths, description: z.description.get() }).collect(),
            files: repo.files.len(),
        },
        items: wanted.into_iter().map(|path| item(repo, refs, path)).collect(),
        focus: Vec::new(),
        truncated,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Settings;
    use std::fs;

    #[test]
    fn packet_describes_files_dirs_and_missing_paths_with_evidence() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join("docs")).unwrap();
        fs::create_dir_all(root.join("art")).unwrap();
        fs::write(root.join("art/hero.png"), b"\x89PNG\r\n\x1a\n").unwrap();
        fs::write(root.join("docs/guide.md"), "![hero](../art/hero.png)\n[missing](../art/none.png)\n").unwrap();
        let root = crate::scan::root(root).unwrap();
        let settings = Settings::load(&root, None).unwrap();
        let repo = Repo::scan(root, settings).unwrap();
        let refs = RefIndex::scan(&repo).unwrap();
        let paths = ["art/hero.png", "./art/hero.png", "docs", "docs/guide.md", "nowhere.txt"].map(String::from);
        let value = serde_json::to_value(packet(&repo, &refs, &paths).unwrap()).unwrap();
        assert_eq!(value["version"], 1);
        assert_eq!(value["project"]["files"], 2);
        let items = value["items"].as_array().unwrap();
        assert_eq!(items.iter().map(|i| i["path"].as_str().unwrap()).collect::<Vec<_>>(), ["art/hero.png", "docs", "docs/guide.md", "nowhere.txt"]);
        assert_eq!(items[0]["type"], "file");
        let inbound = &items[0]["inbound"];
        assert_eq!(inbound["hard_total"].as_u64().unwrap() + inbound["soft_total"].as_u64().unwrap(), 1);
        let shown = if inbound["hard_total"] == 1 { &inbound["hard"][0] } else { &inbound["soft"][0] };
        assert_eq!((shown["from"].as_str(), shown["line"].as_u64()), (Some("docs/guide.md"), Some(1)));
        assert_eq!(items[1]["type"], "dir");
        assert_eq!(items[1]["files"], 1);
        assert_eq!(items[2]["outbound"]["total"], 2);
        assert_eq!(items[2]["outbound"]["refs"][1]["broken"], true);
        assert_eq!(items[3]["type"], "missing");
        assert!(items[3].get("inbound").is_none());
        let many: Vec<String> = (0..MAX_PATHS + 3).map(|n| format!("f{n}")).collect();
        let capped = packet(&repo, &refs, &many).unwrap();
        assert!(capped.truncated);
        assert_eq!(capped.items.len(), MAX_PATHS);
        assert!(packet(&repo, &refs, &["../escape".into()]).is_err());
    }
}
