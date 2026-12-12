use repograph_core::{
    api::{Scope, ZoneRole},
    config::Settings,
    i18n::{LOCALES, Locale},
    refs::index::RefIndex,
    scan::Repo,
};
use std::{fs, path::Path};
fn put(dir: &Path, p: &str, s: &str) {
    let p = dir.join(p);
    fs::create_dir_all(p.parent().unwrap()).unwrap();
    fs::write(p, s).unwrap();
}
fn pack(id: &str, body: &str) -> String {
    format!("[pack]\nname='{id}'\nlabel='{id}'\ndescription=''\ndetect=[]\n{body}")
}

#[test]
fn planning_uses_pack_labels_and_project_overrides() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let settings = Settings::load(root, None).unwrap();
    assert!(!settings.config.planning.enabled);

    put(
        root,
        "packs/planning.toml",
        &pack("planning", "[planning]\nenabled=true\nlabel='需求佇列'\nprompt_brief_label='交付條件'"),
    );
    put(root, "repograph.toml", "use=['planning']");
    let settings = Settings::load(root, None).unwrap();
    assert!(settings.config.planning.enabled);
    assert_eq!(settings.config.planning.label.get(), "需求佇列");

    put(
        root,
        "repograph.toml",
        "use=['planning']\n[planning]\nenabled=false\nlabel='工作清單'\nused_in_hint_placeholder='選填用途'",
    );
    let planning = Settings::load(root, None).unwrap().config.planning;
    assert!(!planning.enabled);
    assert_eq!(planning.label.get(), "工作清單");
    assert_eq!(planning.used_in_hint_placeholder.get(), "選填用途");
    assert_eq!(planning.prompt_brief_label.get(), "交付條件");
    assert_eq!(planning.used_in_hint_label, settings.config.planning.used_in_hint_label);
}

#[test]
fn localized_pack_loads_and_serializes_as_api_strings() {
    use repograph_core::{api::CatalogFile, index::Index};

    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "repograph.toml", "use=['art']\n[planning]\nlabel='My work'");
    put(root, "packs/art.toml", r#"
[pack]
name = "art"
label = { en = "Artwork", zh-CN = "美术", zh-TW = "美術" }
description = { en = "Artwork rules" }

[planning]
label = { en = "Work", zh-TW = "作業" }
prompt_brief_label = { en = "Brief", zh-CN = "简述", zh-TW = "簡述" }

[[taxonomy.assets]]
id = "wireframe"
label = { en = "Wireframe", zh-CN = "线框", zh-TW = "線框" }
note = { zh-CN = "设计图", zh-TW = "設計圖" }

[[review.fields]]
id = "approved"
label = { en = "Approved", zh-CN = "通过", zh-TW = "通過" }
type = "bool"
"#);
    let settings = Settings::load(root, None).unwrap();
    let i = Index::build(root.into(), settings).unwrap();
    let settings = &i.repo.settings;
    let catalog = CatalogFile::default();
    let taxonomy = i.taxonomy(&catalog);
    for (locale, pack, category, brief, approved) in [
        (Locale::En, "Artwork", "Wireframe", "Brief", "Approved"),
        (Locale::ZhCn, "美术", "线框", "简述", "通过"),
        (Locale::ZhTw, "美術", "線框", "簡述", "通過"),
    ] {
        assert_eq!(settings.packs[0].label.get_in(locale), pack);
        assert_eq!(settings.packs[0].description.get_in(locale), "Artwork rules");
        assert_eq!(taxonomy.assets[0].node.label.get_in(locale), category);
        assert_eq!(settings.config.planning.prompt_brief_label.get_in(locale), brief);
        assert_eq!(settings.config.review.fields[0].protect_label.get_in(locale), approved);
    }
    for locale in LOCALES {
        assert_eq!(settings.config.planning.label.get_in(locale), "My work");
    }
    let json = serde_json::to_value(taxonomy).unwrap();
    assert_eq!(json["assets"][0]["label"], "線框");
    assert_eq!(json["assets"][0]["note"], "設計圖");
    assert_eq!(serde_json::to_value(&settings.packs).unwrap()[0]["label"], "美術");
}

#[test]
fn generated_boundary_labels_resolve_from_codes_and_legacy_text() {
    let dir = tempfile::tempdir().unwrap();
    for label in ["repograph:default-boundary-rule", "src 不可引用 private"] {
        put(dir.path(), "repograph.toml", &format!(
            "[[modules.rules]]\nid='access'\nlabel='{label}'\nfrom=['src']\nto=['private']"
        ));
        let settings = Settings::load(dir.path(), None).unwrap();
        let label = &settings.config.modules.rules[0].label;
        assert_eq!(label.get_in(Locale::En), "src cannot reference private");
        assert_eq!(label.get_in(Locale::ZhTw), "src 不可引用 private");
    }
}

#[test]
fn project_and_pack_cannot_register_executable_tools() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let declaration = "[tools.local]\npath='/not-an-allowed-program'";
    put(root, "repograph.toml", declaration);
    let error = Settings::load(root, None).unwrap_err();
    assert!(format!("{error:#}").contains("不能登記程式"));
    put(root, "packs/local.toml", &pack("local", declaration));
    put(root, "repograph.toml", "use=['local']");
    let error = Settings::load(root, None).unwrap_err();
    assert!(format!("{error:#}").contains("不能登記程式"));
}

#[test]
fn scan_infers_only_gaps_between_configured_zones() {
    use repograph_core::{
        api::{CatalogFile, Hygiene},
        index::Index,
        overview,
    };
    let d = tempfile::tempdir().unwrap();
    let r = d.path();
    put(
        r,
        "repograph.toml",
        "[zones.new]\npaths=['partial/inner']\nrole='code'\n\
         [zones.root]\npaths=['README.md']\n",
    );
    for p in [
        "New/pic.png",
        "partial/inner/a.png",
        "partial/b.png",
        "README.md",
        "notes.md",
    ] {
        put(r, p, "");
    }
    let i = Index::build(r.into(), Settings::load(r, None).unwrap()).unwrap();
    let owner = |p| i.repo.zone(i.repo.file(p).unwrap().zone).map(|(id, _)| id);
    assert_eq!(owner("New/pic.png"), Some("new-"));
    assert_eq!(owner("partial/inner/a.png"), Some("new"));
    assert_eq!(owner("partial/b.png"), None);
    assert_eq!(owner("README.md"), Some("root"));
    assert_eq!(owner("notes.md"), Some("root-"));
    let h = Hygiene::default();
    let c = CatalogFile::default();
    let view = overview::build(&i, &h, &c, None).unwrap();
    assert_eq!(
        view.zones.iter().map(|z| (z.id, z.inferred)).collect::<Vec<_>>(),
        [
            ("new", false),
            ("root", false),
            ("root-", true),
            ("new-", true),
            ("_unzoned", false),
        ]
    );
    assert_eq!(view.zones[3].role, ZoneRole::Production);
}

#[test]
fn layers_use_project_base_lists_and_whole_keyed_replacement() {
    let repo = tempfile::tempdir().unwrap();
    let ext = tempfile::tempdir().unwrap();
    let r = repo.path();
    let p = ext.path();
    put(
        r,
        ".repograph/packs/alpha.toml",
        &pack("alpha", "[scan]\nnoise_dirs=['shadowed']"),
    );
    put(
        p,
        "packs/alpha.toml",
        &pack(
            "alpha",
            r#"
[scan]
noise_dirs=['first','shared']
[zones.lab]
paths=['hidden']
role='code'
[[taxonomy.assets]]
id='a'
label='A'
note='from pack'
[taxonomy]
max_leaf=8
[[review.fields]]
id='lock'
label='A'
type='bool'
protects=true
"#,
        ),
    );
    put(
        r,
        ".repograph/packs/beta.toml",
        &pack(
            "beta",
            r#"
[scan]
noise_dirs=['second','shared']
[taxonomy]
max_leaf=4
[[taxonomy.assets]]
id='b'
label='B'
"#,
        ),
    );
    put(p, "guide.md", "classification notes");
    put(
        p,
        "external.toml",
        r#"use=['alpha','beta']
[scan]
noise_dirs=['project','shared','project']
exclude=[]
[zones.lab]
paths=['work']
[taxonomy]
guide='guide.md'
max_leaf=1
[[taxonomy.assets]]
id='a'
label='New A'
[[taxonomy.assets]]
id='a/c'
label='Child'
[[review.fields]]
id='lock'
label='New'
type='text'
"#,
    );
    let s = Settings::load(r, Some(&p.join("external.toml"))).unwrap();
    let c = &s.config;
    assert_eq!(
        s.packs.iter().map(|p| p.name.as_str()).collect::<Vec<_>>(),
        ["alpha", "beta"]
    );
    assert_eq!(s.guide.as_deref(), Some("classification notes"));
    assert_eq!(c.taxonomy.max_leaf, Some(1));
    assert_eq!(c.scan.noise_dirs, ["project", "shared", "first", "second"]);
    assert!(c.scan.exclude.is_empty());
    assert_eq!(c.zones["lab"].role, ZoneRole::Experiment);
    assert_eq!(c.zones["lab"].paths, ["work"]);
    let nodes = c.taxonomy.nodes(Scope::Assets);
    assert_eq!(
        nodes.iter().map(|n| n.id.as_str()).collect::<Vec<_>>(),
        ["a", "a/c", "b"]
    );
    assert_eq!((nodes[0].label.get(), nodes[0].note.get()), ("New A", ""));
    assert!(!c.review.fields[0].protects);
    assert_eq!(c.review.fields[0].protect_label.get(), "New");
}
#[test]
fn project_zones_lead_and_overridden_zones_take_their_project_position() {
    let repo = tempfile::tempdir().unwrap();
    let r = repo.path();
    put(
        r,
        "packs/alpha.toml",
        &pack(
            "alpha",
            "[zones]\nshared={paths=['old']}\nzulu={paths=['z']}\nalpha={paths=['a']}",
        ),
    );
    put(
        r,
        "packs/beta.toml",
        &pack(
            "beta",
            "[zones]\nzulu={paths=['new-z']}\nextra={paths=['e']}",
        ),
    );
    put(
        r,
        "repograph.toml",
        "use=['alpha','beta']\n[zones]\nwork={paths=['w']}\nshared={paths=['new']}\ndocs={paths=['d']}",
    );
    let zones = Settings::load(r, None).unwrap().config.zones;
    assert_eq!(
        zones.keys().map(String::as_str).collect::<Vec<_>>(),
        ["work", "shared", "docs", "zulu", "alpha", "extra"]
    );
    assert_eq!(zones["shared"].paths, ["new"]);
    assert_eq!(zones["zulu"].paths, ["new-z"]);
}
#[test]
fn invalid_categories_rules_identifiers_and_pack_schemas_name_the_offending_key() {
    let t = tempfile::tempdir().unwrap();
    let r = t.path();
    for (text, key) in [
        ("use=['absent']", "absent"),
        ("use=['../escape']", "use"),
        ("[taxonomy]\nassets=[{id='a/b',label='B'}]", "上層類別"),
        (
            "[taxonomy]\ndocs=[{id='a',label='A'},{id='a',label='Again'}]",
            "重複",
        ),
        (
            "[taxonomy]\nassets=[{id='_none',label='Reserved'}]",
            "taxonomy.assets",
        ),
        (
            "[taxonomy]\nassets=[{id='A',label='Upper'}]",
            "taxonomy.assets",
        ),
        (
            "[taxonomy]\ndocs=[{id='x',label='X'}]\nrules=[{scope='assets',glob='**',category='x'}]",
            "taxonomy.rules.category",
        ),
        (
            "[taxonomy]\nrules=[{scope='docs',glob='[',category='x'}]",
            "glob",
        ),
        (
            "[[references.patterns]]\nid='p'\nlabel='P'\nregex='['",
            "regex",
        ),
    ] {
        put(r, "repograph.toml", text);
        let err = format!("{:#}", Settings::load(r, None).unwrap_err());
        assert!(err.contains("repograph.toml") && err.contains(key), "{err}");
    }
    put(r, "packs/a.toml", &pack("a", "[project]\nname='no'"));
    put(r, "repograph.toml", "use=['a']");
    let err = format!("{:#}", Settings::load(r, None).unwrap_err());
    assert!(err.contains("a.toml") && err.contains("project"), "{err}");
}
#[test]
fn pattern_only_extensions_do_not_enable_builtin_extractors_and_slash_defaults_to_repo() {
    let t = tempfile::tempdir().unwrap();
    let r = t.path();
    let cfg = tempfile::tempdir().unwrap();
    put(
        cfg.path(),
        "custom.toml",
        r#"[references]
extensions=['md']
[[references.patterns]]
id='x'
label='X'
regex='x://[^ ]+'
extensions=['notes']
[[references.roots]]
prefix='x://'
base={nearest_ancestor_with='marker',fallback_single=true}
"#,
    );
    put(r, "pkg/marker", "");
    put(r, "pkg/library.png", "");
    put(r, "pkg/public/p.png", "");
    put(r, "p.png", "");
    put(r, "pkg/msg.notes", "[bad](missing.png) x://library.png");
    put(r, "pkg/README.md", "[ok](/p.png)");
    let repo = Repo::scan(
        r.into(),
        Settings::load(r, Some(&cfg.path().join("custom.toml"))).unwrap(),
    )
    .unwrap();
    let refs = RefIndex::scan(&repo).unwrap();
    let p = refs.outbound_file("pkg/msg.notes");
    assert_eq!(p.len(), 1);
    assert_eq!(p[0].target.as_deref(), Some("pkg/library.png"));
    assert_eq!(
        refs.outbound_file("pkg/README.md")[0].target.as_deref(),
        Some("p.png")
    );
}

#[cfg(unix)]
#[test]
fn packs_detection_and_guide_reject_symlink_escapes_but_allow_both_trusted_roots() {
    use std::os::unix::fs::symlink;
    let repo = tempfile::tempdir().unwrap();
    let external = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let (r, e, x) = (repo.path(), external.path(), outside.path());
    let config = e.join("external.toml");
    let rejected = |key: &str| {
        let err = format!("{:#}", Settings::load(r, Some(&config)).unwrap_err());
        assert!(
            err.contains(key) && err.contains("outside the allowed roots"),
            "{err}"
        );
    };
    put(x, "packs/local.toml", &pack("local", ""));
    put(e, "external.toml", "use=['local']");
    symlink(x.join("packs"), r.join("packs")).unwrap();
    let scanned = Repo::scan(r.into(), Settings::inferred(r).unwrap()).unwrap();
    let err = format!(
        "{:#}",
        repograph_core::config::suggested_packs(&scanned).unwrap_err()
    );
    assert!(
        err.contains("pack.detect") && err.contains("outside the allowed roots"),
        "{err}"
    );
    fs::create_dir(e.join("packs")).unwrap();
    symlink(x.join("packs/local.toml"), e.join("packs/local.toml")).unwrap();
    rejected("use");
    fs::remove_file(e.join("packs/local.toml")).unwrap();
    put(r, "local.toml", &pack("local", ""));
    symlink(r.join("local.toml"), e.join("packs/local.toml")).unwrap();
    put(
        e,
        "external.toml",
        "use=['local']\n[taxonomy]\nguide='notes'",
    );
    put(x, "secret", "not a guide");
    symlink(x.join("secret"), e.join("notes")).unwrap();
    rejected("taxonomy.guide");
    fs::remove_file(e.join("notes")).unwrap();
    fs::create_dir(e.join("notes")).unwrap();
    let err = format!("{:#}", Settings::load(r, Some(&config)).unwrap_err());
    assert!(
        err.contains("taxonomy.guide") && err.contains("regular file"),
        "{err}"
    );
    fs::remove_dir(e.join("notes")).unwrap();
    put(r, "guide", "allowed");
    symlink(r.join("guide"), e.join("notes")).unwrap();
    let settings = Settings::load(r, Some(&config)).unwrap();
    assert_eq!(settings.guide.as_deref(), Some("allowed"));
    assert_eq!(settings.packs[0].name, "local");
    symlink(&config, r.join("repograph.toml")).unwrap();
    let err = format!("{:#}", Settings::load(r, None).unwrap_err());
    assert!(
        err.contains("config") && err.contains("outside the allowed roots"),
        "{err}"
    );
}

#[test]
fn glob_length_and_count_limits_fail_with_the_declaring_key() {
    let d = tempfile::tempdir().unwrap();
    for (config, key) in [
        (
            format!(
                "[taxonomy]\nrules=[{{scope='assets',category='x',glob='{}'}}]",
                "?".repeat(4097)
            ),
            "taxonomy.rules.glob",
        ),
        (
            format!(
                "[[units]]\nid='x'\nlabel='X'\nmanifest='index'\nroots=[{}]",
                "'*',".repeat(1025)
            ),
            "units.roots",
        ),
    ] {
        put(d.path(), "repograph.toml", &config);
        let err = format!("{:#}", Settings::load(d.path(), None).unwrap_err());
        assert!(err.contains(key) && err.contains("萬用字元樣式"), "{err}");
    }
}

#[test]
fn project_child_override_can_precede_its_pack_parent_and_leads_its_siblings() {
    use repograph_core::{api::CatalogFile, classify, index::Index};
    let d = tempfile::tempdir().unwrap();
    let r = d.path();
    put(
        r,
        "packs/tree.toml",
        &pack(
            "tree",
            "[taxonomy]\nassets=[{id='art',label='Art'},{id='art/other',label='Other'},{id='art/lead',label='Old'}]",
        ),
    );
    put(
        r,
        "repograph.toml",
        "use=['tree']\n[taxonomy]\nassets=[{id='art/lead',label='Leading'},{id='local',label='Local'}]",
    );
    let i = Index::build(r.into(), Settings::load(r, None).unwrap()).unwrap();
    let c = CatalogFile::default();
    let batch = classify::pending(&i, &c, Scope::Assets, &[], 0, 1).unwrap();
    assert_eq!(
        batch
            .taxonomy
            .iter()
            .map(|n| n.id.as_str())
            .collect::<Vec<_>>(),
        ["local", "art", "art/lead", "art/other"]
    );
    let tree = i.taxonomy(&c);
    assert_eq!(tree.assets[0].node.id, "local");
    assert_eq!(tree.assets[1].children[0].node.label.get(), "Leading");
    assert_eq!(tree.assets[1].children[1].node.id, "art/other");
}

#[test]
fn config_pack_two_detection_is_opt_in_and_lists_plugin_recommendations() {
    use repograph_core::config::{pack_catalog, suggested_packs};
    for (id, marker) in [
        ("ai-ml-research", "research/evaluation.ipynb"),
        ("backend-api-iac", "api/openapi.yaml"),
        ("creative-3d-media", "scenes/example.blend"),
        ("dbt-sql", "dbt_project.yml"),
        ("docs-knowledge", "mkdocs.yml"),
        ("embedded-kicad", "hardware/controller.kicad_pro"),
        ("frontend-design-system", ".storybook/main.ts"),
        ("gitops-k8s", "deploy/Chart.yaml"),
        ("mobile-crossplatform", "pubspec.yaml"),
        ("oss-sdk-compliance", "sbom/components.cdx.json"),
        ("polyglot-monorepo", "pnpm-workspace.yaml"),
        ("unity", "ProjectSettings/ProjectVersion.txt"),
    ] {
        let d = tempfile::tempdir().unwrap();
        let r = d.path();
        put(r, marker, "");
        let repo = Repo::scan(r.into(), Settings::load(r, None).unwrap()).unwrap();
        assert!(repo.settings.packs.is_empty());
        let suggested = suggested_packs(&repo).unwrap();
        assert!(suggested.iter().any(|p| p.name == id), "{id}");
        let listed = pack_catalog(&repo).unwrap().into_iter().find(|p| p.info.name == id).unwrap().info;
        put(r, "repograph.toml", &format!("use=['{id}']"));
        let config = Settings::load(r, None).unwrap();
        assert!(!listed.recommended_plugins.is_empty());
        let enabled = config.packs.iter().find(|p| p.name == id).unwrap();
        assert_eq!(enabled.recommended_plugins, listed.recommended_plugins);
        assert_eq!(enabled.path, listed.path);
    }
}

#[test]
fn config_kinds_families_and_pack_inheritance_follow_layer_priority() {
    use repograph_core::api::FileKind;
    let d = tempfile::tempdir().unwrap();
    let r = d.path();
    let cfg = |body: &str| put(r, "repograph.toml", body);
    let scan = || Repo::scan(r.into(), Settings::load(r, None).unwrap()).unwrap();
    for path in ["a.PNG", "a.thumb", "b.png"] { put(r, path, ""); }
    put(r, "packs/first.toml", &pack("first", "pack_version=2\n[kinds]\npng='doc'\n[[families]]\nid='art'\nlabel='第一'\npattern='^(.+)\\.(?i:png|thumb)$'"));
    put(r, "packs/last.toml", &pack("last", "pack_version=2\nextends=['first']\n[kinds]\npng='code'\n[[families]]\nid='art'\nlabel='第二'\npattern='^(.+)\\.(?i:png|thumb)$'"));
    assert_eq!(scan().file("a.PNG").unwrap().kind, FileKind::Image);
    cfg("use=['first']");
    assert_eq!(scan().file("a.PNG").unwrap().kind, FileKind::Doc);
    cfg("use=['last']");
    let repo = scan();
    assert_eq!(repo.file("a.PNG").unwrap().kind, FileKind::Code);
    let groups = repo.logical_families();
    assert_eq!(groups.len(), 1);
    assert_eq!((groups[0].label, groups[0].key), ("第二", "a"));
    assert_eq!(groups[0].paths, ["a.PNG", "a.thumb"]);
    cfg("use=['first','last']\n[kinds]\npng='data'");
    assert_eq!(scan().file("a.PNG").unwrap().kind, FileKind::Data);
    put(r, "packs/first.toml", &pack("first", "pack_version=2\nextends=['last']"));
    assert!(format!("{:#}", Settings::load(r, None).unwrap_err()).contains("循環"));
}

#[test]
fn config_embedded_resolvers_resolve_real_tokens_and_ignore_ambiguous_keys() {
    let d = tempfile::tempdir().unwrap();
    let r = d.path();
    for (p, body) in [
        ("repograph.toml", "use=['unity','frontend-design-system','dbt-sql','polyglot-monorepo']"),
        ("Assets/item.png", ""),
        ("Assets/item.png.meta", "guid: 11223344556677889900aabbccddeeff\n"),
        ("Assets/use.prefab", "texture: {guid: 11223344556677889900aabbccddeeff}"),
        ("app/tsconfig.json", r#"{"compilerOptions":{"baseUrl":"src","paths":{"@/*":["missing/*","lib/*"],"@/ui/*":["ui/*"]}}}"#),
        ("app/src/ui/card.tsx", ""),
        ("app/src/lib/ui/card.tsx", ""),
        ("app/src/lib/helper.ts", ""),
        ("app/src/main.ts", "import { card } from '@/ui/card';\nimport helper from '@/helper';"),
        ("sibling/main.ts", "import helper from '@/helper';"),
        ("lib/package.json", r#"{"name":"@local/lib"}"#),
        ("app/package.json", r#"{"dependencies":{"@local/lib":"workspace:*"}}"#),
        ("models/staging/orders.sql", ""),
        ("models/one/common.sql", ""),
        ("models/two/common.sql", ""),
        ("models/marts/final.sql", "select * from {{ ref('orders') }} join {{ ref('common') }}"),
    ] { put(r, p, body); }
    let repo = Repo::scan(r.into(), Settings::load(r, None).unwrap()).unwrap();
    let refs = RefIndex::scan(&repo).unwrap();
    let hit = |src, raw, dest| refs.outbound_file(src).iter()
        .any(|r| r.raw == raw && r.target.as_deref() == Some(dest) && !r.broken);
    assert!(hit("Assets/use.prefab", "11223344556677889900aabbccddeeff", "Assets/item.png"));
    assert!(hit("app/src/main.ts", "@/ui/card", "app/src/ui/card.tsx"));
    assert!(hit("app/src/main.ts", "@/helper", "app/src/lib/helper.ts"));
    assert!(!hit("sibling/main.ts", "@/helper", "app/src/lib/helper.ts"));
    assert!(hit("app/package.json", "@local/lib", "lib/package.json"));
    assert!(hit("models/marts/final.sql", "orders", "models/staging/orders.sql"));
    assert!(!refs.outbound_file("models/marts/final.sql").iter().any(|r| r.raw == "common" && !r.broken));
}

#[test]
fn config_pack_one_preserves_legacy_roots_and_sidecars() {
    let d = tempfile::tempdir().unwrap();
    let r = d.path();
    put(r, "repograph.toml", "use=['godot','field-work','public-credits','web-public']");
    put(r, "packs/field-work.toml", "[pack]\nname='field-work'\nlabel='Field work'\ndescription='Index field work manifests.'\ndetect=['work-items/*/TASK.md']\n[[units]]\nid='field-work'\nlabel='Field work'\nroots=['work-items/*']\nmanifest='TASK.md'");
    put(r, "packs/public-credits.toml", "[pack]\nname='public-credits'\nlabel='Public credits'\ndescription='Protect material included in public credits.'\ndetect=[]\n[[review.fields]]\nid='published_credit'\nlabel='Published credit'\ntype='bool'\nprotects=true");
    put(r, "game/project.godot", "[application]\nconfig/icon=\"res://icon.png\"\n");
    put(r, "game/icon.png", "");
    put(r, "game/item.png", "");
    put(r, "game/main.gd", "load(\"res://item.png\")");
    let repo = Repo::scan(r.into(), Settings::load(r, None).unwrap()).unwrap();
    assert_eq!(repo.settings.config.cleanup.sidecars, ["{path}.import", "{path}.uid"]);
    assert!(repo.settings.packs.iter().all(|p| p.recommended_plugins.is_empty()));
    let refs = RefIndex::scan(&repo).unwrap();
    assert_eq!(refs.outbound_file("game/main.gd")[0].target.as_deref(), Some("game/item.png"));
    assert_eq!(refs.outbound_file("game/project.godot")[0].target.as_deref(), Some("game/icon.png"));
    assert_eq!(refs.usage("game/icon.png").inbound, 1);
}

#[test]
fn config_header_sniff_respects_explicit_kinds_and_keeps_keys_out_of_content() {
    use repograph_core::{api::{CatalogFile, FileKind}, classify, index::Index, text};
    use sha2::{Digest, Sha256};
    let d = tempfile::tempdir().unwrap();
    let r = d.path();
    put(r, "repograph.toml", "[kinds]\nopaque='other'\npdf='doc'\n[references]\nextensions=['md','pem']");
    let png = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\0\x01\0\0\0\x01\x08\x06\0\0\0";
    for name in ["image", "declared.opaque", "wrong.txt"] { fs::write(r.join(name), png).unwrap(); }
    let key = "-----BEGIN ENCRYPTED PRIVATE KEY-----\n[secret](image)\n-----END ENCRYPTED PRIVATE KEY-----";
    put(r, "key.md", key);
    put(r, "key.pem", key);
    put(r, "cert.pem", "-----BEGIN CERTIFICATE-----\npublic");
    let md = "# 原文\n\n[公開](image)\n";
    let binary = b"%PDF-\0[not markdown](image)";
    put(r, "plain.md", md);
    fs::write(r.join("report.pdf"), binary).unwrap();
    let i = Index::build(r.into(), Settings::load(r, None).unwrap()).unwrap();
    assert_eq!(i.repo.file("image").unwrap().kind, FileKind::Image);
    assert_eq!(i.repo.file("declared.opaque").unwrap().kind, FileKind::Other);
    assert_eq!(i.repo.file("wrong.txt").unwrap().kind, FileKind::Data);
    for name in ["key.md", "key.pem"] {
        assert!(i.repo.file(name).unwrap().private_key);
        assert!(i.refs.outbound_file(name).is_empty());
        assert!(i.repo.open(name).is_err());
        assert!(text::preview(&i.repo, name).is_err());
    }
    assert!(text::preview(&i.repo, "cert.pem").unwrap().content.contains("public"));
    put(r, "cert.pem", key);
    assert!(i.repo.open("cert.pem").is_err());
    let c = CatalogFile::default();
    for name in ["key.md", "report.pdf"] {
        let detail = i.doc_detail(&c, "", name).unwrap();
        assert_eq!(detail.title, name);
        assert_eq!(detail.markdown, "");
    }
    assert_eq!(i.doc_detail(&c, "", "plain.md").unwrap().markdown, md);
    let jobs = classify::pending(&i, &c, Scope::Docs, &[], 0, 10).unwrap();
    assert!(!jobs.items.iter().any(|j| j.path == "key.md"));
    for (name, bytes) in [("report.pdf", binary.as_slice()), ("plain.md", md.as_bytes())] {
        let job = jobs.items.iter().find(|j| j.path == name).unwrap();
        assert_eq!(job.sha256.to_string(), hex::encode(Sha256::digest(bytes)));
    }
}

#[test]
fn config_streams_pem_bundles_before_references_previews_and_classification() {
    use repograph_core::{api::CatalogFile, classify, index::Index, text};
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    put(root, "repograph.toml", "[[classification]]\nglob='*.pem'\nscope='docs'\n[references]\nextensions=['md','pem']");
    put(root, "note.md", "# Normal\n");
    let cert = format!("-----BEGIN CERTIFICATE-----\n{}\n-----END CERTIFICATE-----\n", "A".repeat(16400));
    put(root, "public.pem", &cert);
    let bundle = format!("{cert}-----BEGIN PRIVATE KEY-----\n[note](note.md)\n-----END PRIVATE KEY-----");
    for name in ["bundle.pem", "bundle.md"] { put(root, name, &bundle); }
    put(root, "large.pem", &cert);
    fs::OpenOptions::new().write(true).open(root.join("large.pem")).unwrap().set_len(3 * 1024 * 1024).unwrap();
    let i = Index::build(root.into(), Settings::load(root, None).unwrap()).unwrap();
    assert!(text::preview(&i.repo, "public.pem").unwrap().content.contains("END CERTIFICATE"));
    for name in ["bundle.pem", "bundle.md", "large.pem"] {
        assert!(i.repo.file(name).is_some());
        assert!(i.repo.open(name).is_err());
        assert!(i.refs.outbound_file(name).is_empty());
    }
    let c = CatalogFile::default();
    assert!(i.doc_detail(&c, "", "bundle.md").is_err());
    let jobs = classify::pending(&i, &c, Scope::Docs, &[], 0, 10).unwrap();
    assert_eq!(jobs.items.iter().map(|i| i.path).collect::<Vec<_>>(), ["note.md", "public.pem"]);
}

#[test]
fn config_roots_use_longest_prefix_then_highest_priority_layer() {
    let d = tempfile::tempdir().unwrap();
    let r = d.path();
    let mapping = |prefix: &str, dir: &str| format!(
        "[[references.roots]]\nprefix='{prefix}'\nbase={{nearest_ancestor_with='marker'}}\ntry=['{dir}']\n"
    );
    for p in ["marker", "first/item.png", "last/item.png", "project/item.png", "specific/item.png"] {
        put(r, p, "");
    }
    put(r, "packs/first.toml", &pack("first", &format!("pack_version=2\n{}{}", mapping("asset://", "first"), mapping("asset://detail/", "specific"))));
    put(r, "packs/last.toml", &pack("last", &format!("pack_version=2\n{}", mapping("asset://", "last"))));
    put(r, "guide.md", "[a](asset://item.png)\n[b](asset://detail/item.png)");
    for (extra, expected) in [(String::new(), "last/item.png"), (mapping("asset://", "project"), "project/item.png")] {
        put(r, "repograph.toml", &format!("use=['first','last']\n{extra}"));
        let repo = Repo::scan(r.into(), Settings::load(r, None).unwrap()).unwrap();
        let refs = RefIndex::scan(&repo).unwrap();
        let paths: Vec<_> = refs.outbound_file("guide.md").iter().map(|r| r.target.as_deref()).collect();
        assert_eq!(paths, [Some(expected), Some("specific/item.png")]);
    }
}

#[test]
fn common_languages_and_line_data_are_recognised_without_packs() {
    use repograph_core::api::FileKind;
    for path in ["ios/App.swift", "native/aec.c", "native/aec.H", "src/Main.java", "cmd/main.go", "ui/Card.vue", "db/schema.sql"] {
        assert_eq!(FileKind::of(path), FileKind::Code, "{path}");
    }
    for path in ["logs/events.jsonl", "data/table.tsv", "Info.xml", "setup.ini"] {
        assert_eq!(FileKind::of(path), FileKind::Data, "{path}");
    }
    for path in ["scripts/player.gd", "lib/libcore.so", "run.marker"] {
        assert_eq!(FileKind::of(path), FileKind::Other, "{path}");
    }
}

#[test]
fn human_pack_choices_override_project_use_but_keep_required_parents() {
    use repograph_core::{api::ConfigSource, config::PackChoices};
    let d = tempfile::tempdir().unwrap();
    let r = d.path();
    put(r, "packs/base.toml", &pack("base", ""));
    put(r, "packs/child.toml", &pack("child", "extends=['base']"));
    put(r, "repograph.toml", "use=['godot','child']");
    let choose = |root: &Path, pairs: &[(&str, bool)]| {
        let choices: PackChoices = pairs.iter().map(|(name, on)| ((*name).to_owned(), *on)).collect();
        Settings::load_choosing(root, None, choices).unwrap()
    };
    let names = |s: &Settings| s.packs.iter().map(|p| p.name.clone()).collect::<Vec<_>>();
    let res = |s: &Settings| s.config.references.patterns.iter().any(|p| p.id.to_string() == "res");
    let followed = choose(r, &[]);
    assert_eq!(names(&followed), ["godot", "base", "child"]);
    assert_eq!(followed.pack_defaults, ["godot", "child"]);
    assert!(res(&followed));
    let chosen = choose(r, &[("godot", false), ("base", false), ("gone", true), ("unity", true)]);
    assert_eq!(names(&chosen), ["base", "child", "unity"]);
    assert_eq!(chosen.packs.iter().find(|p| p.name == "child").unwrap().extends, ["base"]);
    assert!(!res(&chosen));
    let bare = tempfile::tempdir().unwrap();
    let inferred = choose(bare.path(), &[("godot", true)]);
    assert_eq!((inferred.source, inferred.path.is_none(), names(&inferred)), (ConfigSource::Inferred, true, vec!["godot".to_owned()]));
    assert!(res(&inferred));
}
