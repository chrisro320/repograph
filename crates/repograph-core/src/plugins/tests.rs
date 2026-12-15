use super::*;
use std::os::unix::fs::{PermissionsExt, symlink};

const PLUGIN: &str = r#"id = "inspection"
name = "檢查工具"
description = "檢查檔案"
author = "外掛作者"
version = "1.0"
api_version = 1
extensions = [{ point = "check", version = 1 }]
permissions = []
program = "worker"
"#;

const EXEC: &str = r#"permissions = [{ kind = "exec", target = "report-reader-p0-test", purpose = "讀取報告" }]"#;

const WORKBENCH: &str = include_str!("../../../../docs/architecture/plugins/web-stage-workbench/plugin.toml");

fn execute_file(path: &Path) -> PathBuf {
    fs::write(path, "#!/bin/sh\nexit 0\n").unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
    path.canonicalize().unwrap()
}

fn fixture(base: &Path) -> (Registry, PathBuf) {
    let root = base.join("project");
    let source = base.join("plugin");
    let data = base.join("local");
    fs::create_dir(&root).unwrap();
    fs::create_dir(&source).unwrap();
    execute_file(&source.join("worker"));
    (Registry {
        root: root.canonicalize().unwrap(), file: data.join("registry.json"), data,
        legacy_file: base.join("tools.toml"), cached: Default::default(), registered: Default::default(),
    }, source)
}

fn install(registry: &Registry, source: &Path, manifest: &str) -> PluginInfo {
    fs::write(source.join("plugin.toml"), manifest).unwrap();
    let id = registry.install(source).unwrap();
    registry.list(&[]).unwrap().0.into_iter().find(|p| p.id == id).unwrap()
}

#[test]
fn installed_manifest_retains_translations_and_reads_legacy_objects() {
    use crate::i18n::Locale;

    let base = tempfile::tempdir().unwrap();
    let (registry, source) = fixture(base.path());
    let target = "report-reader-p0-test";
    let manifest = PLUGIN
        .replace(r#"name = "檢查工具""#, r#"name = { en = "Inspector", zh-CN = "检查工具", zh-TW = "檢查工具" }"#)
        .replace("permissions = []", &EXEC.replace(r#"purpose = "讀取報告""#,
            r#"purpose = { en = "Read reports", zh-TW = "讀取報告" }"#));
    assert_eq!(install(&registry, &source, &manifest).name, "檢查工具");
    let mut state = inventory(&registry.file).unwrap();
    let current = &state.installed["inspection"].current;
    assert_eq!(current.manifest.name.get_in(Locale::En), "Inspector");
    let permission = &current.manifest.permissions[0];
    assert_eq!(permission.purpose.get_in(Locale::En), "Read reports");
    assert_eq!(permission.technical_target(), Some(target));
    assert!(Manifest::parse(&manifest.replace(&format!(r#"target = "{target}""#),
        &format!(r#"target = {{ en = "{target}" }}"#))).is_err());

    let current = &mut state.installed.get_mut("inspection").unwrap().current;
    current.manifest = Arc::new(Manifest::parse(PLUGIN).unwrap());
    current.manifest_source = None;
    fs::write(&registry.file, serde_json::to_vec(&state).unwrap()).unwrap();
    let legacy = inventory(&registry.file).unwrap();
    assert_eq!(legacy.installed["inspection"].current.manifest.name.get_in(Locale::En), "檢查工具");
}

#[test]
fn permissions_approval_survives_disable_restart_and_project_changes() {
    let tmp = tempfile::tempdir().unwrap();
    let (registry, source) = fixture(tmp.path());
    let initial = install(&registry, &source, PLUGIN);
    assert!(!initial.permissions_approved);
    registry.enable(&initial.id, true, &initial.revision).unwrap();

    let other_root = tmp.path().join("other-project");
    fs::create_dir(&other_root).unwrap();
    let other = Registry { root: other_root.canonicalize().unwrap(), data: registry.data.clone(), file: registry.file.clone(),
        legacy_file: registry.legacy_file.clone(), cached: Default::default(), registered: Default::default() };
    assert!(!other.list(&[]).unwrap().0[0].enabled);
    assert!(other.list(&[]).unwrap().0[0].permissions_approved);
    registry.enable(&initial.id, false, &initial.revision).unwrap();
    assert!(other.list(&[]).unwrap().0[0].permissions_approved);

    let changed = install(&registry, &source, &PLUGIN.replace("permissions = []", EXEC));
    assert!(!changed.permissions_approved);
    registry.enable(&changed.id, true, &changed.revision).unwrap();
    assert!(registry.list(&[]).unwrap().0[0].permissions_approved);
    registry.rollback(&changed.id, &changed.revision).unwrap();
    let restored = registry.list(&[]).unwrap().0.remove(0);
    assert!(restored.permissions_approved);
    assert!(restored.enabled);
}

#[test]
fn changing_to_an_unapproved_permission_set_revokes_existing_project_grants() {
    let tmp = tempfile::tempdir().unwrap();
    let (registry, source) = fixture(tmp.path());
    let initial = install(&registry, &source, &PLUGIN.replace("permissions = []", EXEC));
    registry.enable(&initial.id, true, &initial.revision).unwrap();
    let changed = install(&registry, &source, PLUGIN);
    assert!(!changed.permissions_approved);
    assert!(!changed.enabled);
    registry.enable(&changed.id, true, &changed.revision).unwrap();
    assert!(registry.list(&[]).unwrap().0[0].permissions_approved);
    registry.rollback(&changed.id, &changed.revision).unwrap();
    let prior = registry.list(&[]).unwrap().0.remove(0);
    assert!(prior.permissions_approved);
}

#[test]
fn legacy_active_approval_is_migrated_before_disabling_or_updating() {
    let tmp = tempfile::tempdir().unwrap();
    let (registry, source) = fixture(tmp.path());
    let initial = install(&registry, &source, PLUGIN);
    let mut old = inventory(&registry.file).unwrap();
    let installed = old.installed.get_mut(&initial.id).unwrap();
    installed.approved_permissions = None;
    installed.enabled_in.insert(registry.root.clone());
    fs::write(&registry.file, serde_json::to_vec(&old).unwrap()).unwrap();

    let fresh = Registry { root: registry.root.clone(), data: registry.data.clone(), file: registry.file.clone(),
        legacy_file: registry.legacy_file.clone(), cached: Default::default(), registered: Default::default() };
    assert!(fresh.list(&[]).unwrap().0[0].permissions_approved);
    fresh.enable(&initial.id, false, &initial.revision).unwrap();
    assert!(fresh.list(&[]).unwrap().0[0].permissions_approved);
    let changed = install(&fresh, &source, &PLUGIN.replace("permissions = []", EXEC));
    assert!(!changed.permissions_approved);
    fresh.rollback(&changed.id, &changed.revision).unwrap();
    assert!(fresh.list(&[]).unwrap().0[0].permissions_approved);
}

#[test]
fn permission_fingerprints_include_all_translations_but_not_order() {
    let first = PLUGIN.replace("permissions = []", r#"permissions = [
        { kind = "read", target = "project_readonly", purpose = { en = "Read", zh-TW = "讀取" } },
        { kind = "exec", target = "report-reader-p0-test", purpose = "讀取報告" }
    ]"#);
    let second = first.replace(
        "{ kind = \"read\", target = \"project_readonly\", purpose = { en = \"Read\", zh-TW = \"讀取\" } },\n        { kind = \"exec\", target = \"report-reader-p0-test\", purpose = \"讀取報告\" }",
        "{ kind = \"exec\", target = \"report-reader-p0-test\", purpose = \"讀取報告\" },\n        { kind = \"read\", target = \"project_readonly\", purpose = { en = \"Read\", zh-TW = \"讀取\" } }",
    );
    let changed = first.replace("讀取\" } },", "變更\" } },");
    assert_eq!(permissions_fingerprint(&Manifest::parse(&first).unwrap()), permissions_fingerprint(&Manifest::parse(&second).unwrap()));
    assert_ne!(permissions_fingerprint(&Manifest::parse(&first).unwrap()), permissions_fingerprint(&Manifest::parse(&changed).unwrap()));
}

#[test]
fn specification_manifests_and_lifecycles_match() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs/architecture");
    for (folder, expected) in [("plugins", 16), ("reference-plugins", 2)] {
        let manifests = fs::read_dir(path.join(folder)).unwrap().filter_map(|dir| {
            let manifest = dir.unwrap().path().join("plugin.toml");
            manifest.is_file().then_some(manifest)
        }).collect::<Vec<_>>();
        assert_eq!(manifests.len(), expected);
        for manifest in manifests {
            Manifest::parse(&fs::read_to_string(&manifest).unwrap()).unwrap_or_else(|e| panic!("{manifest:?}: {e}"));
        }
    }
    let spec: serde_json::Value = serde_json::from_str(include_str!("../../../../docs/architecture/extension-points.json")).unwrap();
    for point in spec["extension_points"].as_array().unwrap() {
        let id: Point = serde_json::from_value(point["id"].clone()).unwrap();
        let lifecycle: Lifecycle = serde_json::from_value(point["lifecycle"].clone()).unwrap();
        assert_eq!(id.lifecycle(), lifecycle, "{}", id.as_str());
    }
}

#[test]
fn only_legacy_decisions_14_omits_the_request_locale() {
    let manifest = PLUGIN.replace("inspection", "decisions").replace("1.0", "1.4").replace("\"check\"", "\"judge\"");
    for (source_text, accepts_locale) in [
        (manifest.clone(), false),
        (manifest.replace("decisions", "other"), true),
        (manifest.replace("1.4", "1.5"), true),
        (manifest.replace("\"檢查工具\"", "{ en = 'Classification' }"), true),
    ] {
        let tmp = tempfile::tempdir().unwrap();
        let (registry, source) = fixture(tmp.path());
        let plugin = install(&registry, &source, &source_text);
        registry.enable(&plugin.id, true, &plugin.revision).unwrap();
        assert_eq!(registry.resolve(&plugin.id).unwrap().accepts_locale, accepts_locale);
        assert_eq!(registry.resolve_tool(&plugin.id).unwrap().0.accepts_locale, accepts_locale);
    }
}

#[test]
fn decisions_manifest_retains_its_legacy_shape() {
    let decisions = Manifest::parse(include_str!("../../../../runners/decisions/plugin.toml")).unwrap();
    assert!(decisions.has_point(Point::Judge));
    assert_eq!(decisions.program.as_deref(), Some("judge.mjs"));
    assert_eq!(decisions.timeout_ms, 120_000);
    assert_eq!(decisions.permissions.iter().map(|p| p.kind).collect::<Vec<_>>(), [
        PermissionKind::Read, PermissionKind::Read, PermissionKind::Network, PermissionKind::Network, PermissionKind::Network, PermissionKind::Cost,
    ]);
    assert!(decisions.accepts_sources());
    assert_eq!(decisions.declared_domains().collect::<Vec<_>>(), ["openrouter.ai", "api.openai.com"]);
    let encoded = serde_json::to_value(&decisions).unwrap();
    assert!(encoded.get("judge").is_none());
    assert!(encoded.get("required_capabilities").is_none());
    let installed: Manifest = serde_json::from_value(encoded).unwrap();
    assert_eq!(installed.check_runnable(Point::Judge, &CapabilitySet::new()).unwrap().enabled, CapabilitySet::new());
}

#[test]
fn unknown_tags_and_invalid_permission_targets_are_refused() {
    for (manifest, expected) in [
        (PLUGIN.replace("point = \"check\"", "point = \"judge\", commands = ['unknown']"), "判讀命令"),
        (PLUGIN.replace("point = \"check\"", "point = \"judge\", commands = ['classify','classify']"), "判讀命令"),
        (PLUGIN.replace("point = \"check\"", "point = \"check\", commands = ['estimate']"), "判讀命令"),
        (PLUGIN.replace("\"check\"", "\"unexpected_point\""), "擴充點 \"unexpected_point\""),
        (PLUGIN.replace("permissions = []", &EXEC.replace("\"exec\"", "\"unexpected_permission\"")), "權限種類 \"unexpected_permission\""),
        (PLUGIN.replace("permissions = []", &EXEC.replace("report-reader-p0-test", "/bin/reader")), "不可加上路徑或參數"),
        (PLUGIN.replace("permissions = []", &EXEC.replace("report-reader-p0-test", "reader --flag")), "不可加上路徑或參數"),
        (PLUGIN.replace("permissions = []", &EXEC.replace("\"exec\"", "\"gpu\"")), "不可指定裝置路徑"),
        (PLUGIN.replace("permissions = []", &EXEC.replace("\"exec\"", "\"stage_write\"")), "不可指定寫入路徑"),
        (format!("{PLUGIN}\n[check]\nsuite_label = '健檢'\ncategories = ['contracts']\nunknown = true"), "填寫方式不符"),
        (format!("{PLUGIN}\n[check]\nsuite_label = '健檢'\ncategories = []"), "至少列出一種健檢類別"),
    ] {
        let error = Manifest::parse(&manifest).unwrap_err().to_string();
        assert!(error.contains(expected), "{error}");
    }
}

#[test]
fn negotiated_capabilities_require_support_and_ignore_unknown_options() {
    let manifest = Manifest::parse(&format!("{PLUGIN}\nrequired_capabilities = ['read_table']\noptional_capabilities = ['summary', 'future']")).unwrap();
    let error = manifest.check_runnable(Point::Check, &CapabilitySet::new()).unwrap_err().to_string();
    assert!(error.contains("必要的能力 \"read_table\""), "{error}");
    assert!(error.contains("請更新主程式"), "{error}");
    let supported = CapabilitySet::from(["read_table".to_owned(), "summary".to_owned(), "host_only".to_owned()]);
    let negotiated = manifest.check_runnable(Point::Check, &supported).unwrap();
    assert_eq!(negotiated.enabled, CapabilitySet::from(["read_table".to_owned(), "summary".to_owned()]));
    assert_eq!(negotiated.ignored_optional, CapabilitySet::from(["future".to_owned()]));
}

#[test]
fn warm_session_is_installable_but_not_runnable() {
    let tmp = tempfile::tempdir().unwrap();
    let (registry, source) = fixture(tmp.path());
    let package = WORKBENCH.replace("bin/stage.mjs", "worker");
    let plugin = install(&registry, &source, &package);
    registry.enable(&plugin.id, true, &plugin.revision).unwrap();
    let error = registry.resolve_point(&plugin.id, Point::Workbench, &CapabilitySet::new()).err().unwrap().to_string();
    assert!(error.contains("尚未支援") && error.contains("warm_session"), "{error}");
}

#[test]
fn executable_search_ignores_relative_and_project_controlled_candidates() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("project");
    let project_bin = root.join("bin");
    let external = tmp.path().join("external");
    let trusted = tmp.path().join("trusted");
    let relative_bin = tmp.path().join("relative");
    for dir in [&project_bin, &external, &trusted, &relative_bin] { fs::create_dir_all(dir).unwrap(); }
    let relative_bin = relative_bin.canonicalize().unwrap();
    let relative = PathBuf::from_iter(std::iter::repeat_n("..", env::current_dir().unwrap().components().count() - 1))
        .join(relative_bin.strip_prefix("/").unwrap());
    let root = root.canonicalize().unwrap();
    let target = "report-reader";
    let program = execute_file(&trusted.join(target));
    execute_file(&relative_bin.join(target));
    symlink(execute_file(&root.join("hidden-worker")), external.join(target)).unwrap();
    symlink(&program, project_bin.join(target)).unwrap();
    let project_alias = tmp.path().join("alias-bin");
    symlink(&project_bin, &project_alias).unwrap();
    let unsafe_path = [&relative, &project_bin, &project_alias, &external];
    let search = env::join_paths(unsafe_path.into_iter().chain([&trusted])).unwrap();
    assert_eq!(exec::resolve(&root, target, None, Some(&search)).unwrap(), program);
    let search = env::join_paths(unsafe_path).unwrap();
    let error = exec::resolve(&root, target, None, Some(&search)).unwrap_err().to_string();
    for message in [target, "請安裝", "覆寫路徑"] { assert!(error.contains(message), "{error}"); }
}

#[test]
fn per_plugin_overrides_are_persistent_and_never_fall_back_if_invalid() {
    let tmp = tempfile::tempdir().unwrap();
    let (registry, source) = fixture(tmp.path());
    let manifest = PLUGIN.replace("permissions = []", EXEC);
    let plugin = install(&registry, &source, &manifest);
    let target = "report-reader-p0-test";
    let program = execute_file(&tmp.path().join("local report reader"));
    let override_path = tmp.path().join("preferred-program");
    symlink(&program, &override_path).unwrap();
    registry.set_exec_override(&plugin.id, target, &override_path).unwrap();
    let status = |r: &Registry| r.list(&[]).unwrap().0.into_iter().find(|p| p.id == plugin.id).unwrap().programs.into_iter().next().unwrap();
    let shown = status(&registry);
    assert_eq!((shown.name.as_str(), shown.path.as_deref(), shown.custom, shown.problem.is_none()), (target, Some(program.as_path()), true, true));
    let fallback = execute_file(&tmp.path().join(target));
    let search = Some(tmp.path().as_os_str());
    registry.enable(&plugin.id, true, &plugin.revision).unwrap();
    let reopened = Registry { cached: Default::default(), ..registry };
    assert_eq!(reopened.resolve_exec(&plugin.id, target).unwrap(), program);
    let resolved = reopened.resolve_point(&plugin.id, Point::Check, &CapabilitySet::new()).unwrap();
    assert_eq!(resolved.exec_paths.get(target), Some(&program));
    assert_ne!(resolved.program.path, program);
    assert!(resolved.program.path.starts_with(reopened.data.join("packages")));
    let other = install(&reopened, &source, &manifest.replace("inspection", "other-inspection"));
    reopened.enable(&other.id, true, &other.revision).unwrap();
    assert_eq!(reopened.resolve_exec_with_path(&other.id, target, search).unwrap(), fallback);
    let partial = reopened.resolve_point(&other.id, Point::Check, &CapabilitySet::new()).unwrap();
    assert!(partial.exec_paths.is_empty());
    assert_eq!(partial.missing_exec, [target]);
    let internal = execute_file(&reopened.root.join("project-reader"));
    fs::remove_file(&override_path).unwrap();
    symlink(internal, &override_path).unwrap();
    let error = reopened.resolve_exec_with_path(&plugin.id, target, search).unwrap_err().to_string();
    assert!(error.contains("清除覆寫路徑"), "{error}");
    assert!(reopened.resolve_point(&plugin.id, Point::Check, &CapabilitySet::new()).map(|_| ()).unwrap_err().to_string().contains("清除覆寫路徑"));
    let broken = status(&reopened);
    assert_eq!((broken.path.as_deref(), broken.custom), (Some(override_path.as_path()), true));
    assert!(broken.problem.unwrap().contains("清除覆寫路徑"));
    reopened.clear_exec_override(&plugin.id, target).unwrap();
    assert_eq!(reopened.resolve_exec_with_path(&plugin.id, target, search).unwrap(), fallback);
    let missing = status(&reopened);
    assert_eq!((missing.path, missing.custom), (None, false));
    assert!(missing.problem.unwrap().contains("指定程式位置"));
    assert!(reopened.set_exec_override(&plugin.id, target, &override_path).is_err());
}

#[test]
fn consent_is_preserved_for_a_patch_but_revoked_for_new_access() {
    let tmp = tempfile::tempdir().unwrap();
    let (registry, source) = fixture(tmp.path());
    let mut manifest = PLUGIN.to_owned();
    let plugin = install(&registry, &source, &manifest);
    registry.enable(&plugin.id, true, &plugin.revision).unwrap();
    manifest = manifest.replace("\"1.0\"", "\"1.0.1\"");
    assert!(install(&registry, &source, &manifest).enabled);
    for changed in [
        manifest.replace("[{ point = \"check\", version = 1 }]", "[{ point = \"check\", version = 1 }, { point = \"previewer\", version = 1 }]"),
        manifest.replace("permissions = []", EXEC),
        format!("{manifest}\nrequired_capabilities = ['report']"),
        format!("{manifest}\noptional_capabilities = ['preview']"),
    ] {
        let upgrade = install(&registry, &source, &changed);
        assert!(!upgrade.enabled, "{changed}");
        registry.rollback(&upgrade.id, &upgrade.revision).unwrap();
        let baseline = registry.list(&[]).unwrap().0.pop().unwrap();
        registry.enable(&baseline.id, true, &baseline.revision).unwrap();
    }
}

#[test]
fn source_origins_are_normalized_and_reject_credentials_or_other_schemes() {
    for (base, origin) in [
        ("https://generativelanguage.googleapis.com/v1beta/openai", "https://generativelanguage.googleapis.com:443"),
        ("http://127.0.0.1:11434/v1", "http://127.0.0.1:11434"),
        ("HTTP://GPU-Box.Local:1234", "http://gpu-box.local:1234"),
        ("http://[0:0:0:0:0:0:0:1]:8080/v1", "http://[::1]:8080"),
        ("http://[FE80::A]:8080", "http://[fe80::a]:8080"),
        ("http://[::ffff:127.0.0.1]:8080", "http://[::ffff:7f00:1]:8080"),
        ("http://[1:0:0:2:0:0:3:4]:8080", "http://[1::2:0:0:3:4]:8080"),
        ("http://[1:0:0:2:0:0:0:3]:8080", "http://[1:0:0:2::3]:8080"),
        ("http://[1:2:3:4:5:6:7:0]:8080", "http://[1:2:3:4:5:6:7:0]:8080"),
        ("http://192.168.1.20", "http://192.168.1.20:80"),
        ("http://localhost:11434", "http://localhost:11434"),
    ] { assert_eq!(source_origin(base).unwrap(), origin, "{base}"); }
    for base in ["ftp://example.org", "https://user:pass@example.org", "https://example.org:0", "https://example.org:99999", "https://exa mple.org", "example.org", "https://[::1", "https://ex_ample.org", "", "http://127.1:11434", "http://0x7f.0.0.1", "http://127.000.000.001", "http://2130706433"] {
        assert!(source_origin(base).is_err(), "{base}");
    }
}

#[test]
fn source_grants_follow_host_bindings_and_never_widen_on_upgrade() {
    let tmp = tempfile::tempdir().unwrap();
    let (registry, source) = fixture(tmp.path());
    let judge = PLUGIN.replace("[{ point = \"check\", version = 1 }]", "[{ point = \"judge\", version = 1, commands = ['classify'] }]");
    let declared = judge.replace("permissions = []", r#"permissions = [{ kind = "read", target = "縮圖", purpose = "判讀" }, { kind = "network", target = "openrouter.ai", purpose = "查價" }, { kind = "network", target = "api.openai.com", purpose = "連線" }]"#);
    let plugin = install(&registry, &source, &declared);
    registry.enable(&plugin.id, true, &plugin.revision).unwrap();
    let sources = judge.replace("permissions = []", r#"permissions = [{ kind = "read", target = "縮圖", purpose = "判讀" }, { kind = "network", target = "openrouter.ai", purpose = "查價" }, { kind = "network", target = "model_sources", purpose = "連到你加入的模型來源" }]"#).replace("\"1.0\"", "\"1.1\"");
    let upgraded = install(&registry, &source, &sources);
    assert!(!upgraded.enabled);
    assert!(!upgraded.permissions_approved);
    assert!(upgraded.sources.is_empty());
    registry.enable(&upgraded.id, true, &upgraded.revision).unwrap();
    let program = registry.resolve(&plugin.id).unwrap();
    assert_eq!(&*program.domains, ["openrouter.ai"]);
    assert!(program.endpoints.is_empty());
    registry.bind_source(&plugin.id, "ollama", "http://127.0.0.1:11434").unwrap();
    registry.bind_source(&plugin.id, "ollama-2", "http://127.0.0.1:11434").unwrap();
    registry.bind_source(&plugin.id, "compatible", "http://[::1]:8080").unwrap();
    assert_eq!(&*registry.resolve(&plugin.id).unwrap().endpoints, ["127.0.0.1:11434", "[::1]:8080"]);
    registry.unbind_source(&plugin.id, "ollama").unwrap();
    assert_eq!(registry.resolve(&plugin.id).unwrap().endpoints.len(), 2);
    registry.unbind_source(&plugin.id, "ollama-2").unwrap();
    assert_eq!(&*registry.resolve(&plugin.id).unwrap().endpoints, ["[::1]:8080"]);
    assert!(!registry.rebind_source(&plugin.id, "never-added").unwrap());
    assert!(registry.rebind_source(&plugin.id, "compatible").is_err());
    assert!(registry.rebind_source(&plugin.id, "ollama").unwrap());
    assert!(!registry.rebind_source(&plugin.id, "ollama").is_ok_and(|rebound| rebound));
    assert_eq!(&*registry.resolve(&plugin.id).unwrap().endpoints, ["127.0.0.1:11434", "[::1]:8080"]);
    registry.bind_source(&plugin.id, "ollama-2", "http://10.0.0.5:11434").unwrap();
    registry.unbind_source(&plugin.id, "ollama-2").unwrap();
    registry.bind_source(&plugin.id, "ollama-2", "http://10.0.0.6:11434").unwrap();
    assert_eq!(registry.source_bindings(&plugin.id).unwrap()["ollama-2"], "http://10.0.0.6:11434");
    let widened = sources.replace(r#"{ kind = "network", target = "model_sources", purpose = "連到你加入的模型來源" }"#, r#"{ kind = "network", target = "evil.example.org", purpose = "連線" }"#).replace("\"1.1\"", "\"1.2\"");
    let widened = install(&registry, &source, &widened);
    assert!(!widened.enabled);
    assert!(registry.resolve(&plugin.id).is_err() || registry.resolve(&plugin.id).unwrap().endpoints.is_empty());
}

#[test]
fn plugins_without_model_sources_cannot_gain_endpoints() {
    let tmp = tempfile::tempdir().unwrap();
    let (registry, source) = fixture(tmp.path());
    let plugin = install(&registry, &source, &PLUGIN.replace("[{ point = \"check\", version = 1 }]", "[{ point = \"judge\", version = 1 }]"));
    registry.enable(&plugin.id, true, &plugin.revision).unwrap();
    assert!(registry.bind_source(&plugin.id, "ollama", "http://127.0.0.1:11434").is_err());
    assert!(registry.source_bindings(&plugin.id).is_err());
    assert!(!registry.rebind_source(&plugin.id, "ollama").unwrap());
    assert!(registry.resolve(&plugin.id).unwrap().endpoints.is_empty());
}
