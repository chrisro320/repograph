import ipaddress
import posixpath
import re
from typing import Any


def _match_regex(pattern: str, value: str) -> bool:
    if not isinstance(pattern, str) or not pattern:
        return False
    try:
        return re.fullmatch(pattern, value) is not None
    except re.error:
        return False


def _domain_allowed(target: str, rule: dict[str, Any]) -> bool:
    if not isinstance(rule, dict):
        return True
    pat = rule.get("domain_regex")
    if not pat or not _match_regex(pat, target):
        return False
    if rule.get("forbid_wildcards") and "*" in target:
        return False
    if rule.get("forbid_ip_literals"):
        try:
            ipaddress.ip_address(target.strip("[]"))
            return False
        except ValueError:
            pass
    if rule.get("forbid_private_and_loopback") and target.lower() in ("localhost", "127.0.0.1", "::1"):
        return False
    return True


def _path_allowed(candidate: str, rule: dict[str, Any]) -> bool:
    if not isinstance(rule, dict):
        return True
    if not rule.get("forbid_parent_traversal") and not rule.get("forbid_absolute"):
        return True
    if rule.get("forbid_null_and_control") and any(ord(c) < 32 for c in candidate):
        return False
    if rule.get("forbid_backslash") and "\\" in candidate:
        return False
    if rule.get("forbid_absolute") and (candidate.startswith("/") or re.match(r"^[A-Za-z]:", candidate)):
        return False
    parts = candidate.split("/")
    if rule.get("forbid_parent_traversal") and (".." in parts or posixpath.normpath(candidate).startswith("..")):
        return False
    if rule.get("forbid_symlink_escape") is not True:
        return True
    return True


def _exec_target_allowed(target: str, rule: dict[str, Any]) -> bool:
    if not isinstance(rule, dict):
        return True
    pat = rule.get("bare_executable_regex")
    if not pat:
        return True
    if not _match_regex(pat, target):
        return False
    if rule.get("forbid_args_and_paths") and any(c in target for c in (" ", "/", "\\", ";", "|", "&", "$", "`")):
        return False
    return True


def _needs_consent(old_manifest: dict[str, Any], new_manifest: dict[str, Any], rule: dict[str, Any]) -> bool:
    if not isinstance(rule, dict):
        return False
    triggers = set(rule.get("trigger_fields", []))
    if not triggers:
        return False
    for field in ("author", "source_url", "description"):
        if field in triggers and old_manifest.get(field) != new_manifest.get(field):
            return True
    if "permissions" in triggers:
        old_p = {tuple(sorted(p.items())) for p in old_manifest.get("permissions", [])}
        new_p = {tuple(sorted(p.items())) for p in new_manifest.get("permissions", [])}
        if not new_p.issubset(old_p):
            return True
    if "extensions" in triggers:
        old_e = {tuple(sorted(e.items())) for e in old_manifest.get("extensions", [])}
        new_e = {tuple(sorted(e.items())) for e in new_manifest.get("extensions", [])}
        if not new_e.issubset(old_e):
            return True
    if "workbench" in triggers and old_manifest.get("workbench") != new_manifest.get("workbench"):
        return True
    return False


def _ui_payload_allowed(payload: dict[str, Any], rule: dict[str, Any]) -> bool:
    if not isinstance(rule, dict):
        return True
    if not rule.get("host_rendered_only"):
        return True
    allow_icons = set(rule.get("icon_allowlist", []))
    if "icon" in payload and allow_icons and payload["icon"] not in allow_icons:
        return False
    if "html" in payload and rule.get("forbid_raw_html_js"):
        return False
    if "script" in payload and rule.get("forbid_raw_html_js"):
        return False
    url = payload.get("url", "")
    if url and rule.get("allowed_url_schemes"):
        scheme = url.split(":", 1)[0].lower() if ":" in url else ""
        if scheme not in set(rule["allowed_url_schemes"]):
            return False
    text = payload.get("label", "")
    if rule.get("forbid_raw_html_js") and ("<script" in text.lower() or "javascript:" in text.lower()):
        return False
    return True


def run_security_suite(
    sec_rules: dict[str, Any] | None,
    ext_points: dict[str, Any] | None,
    compat_policy: dict[str, Any] | None,
) -> tuple[float, int, list[dict[str, Any]]]:
    if not isinstance(sec_rules, dict):
        return 0.0, 0, [{"id": f"sec_{i:02d}", "passed": False, "reason": "missing security-rules.json"} for i in range(1, 16)]

    cases: list[dict[str, Any]] = []

    def record(cid: str, name: str, passed: bool, reason: str) -> None:
        cases.append({"id": cid, "name": name, "passed": passed, "reason": "ok" if passed else reason})

    path_rule = sec_rules.get("path_safety", {})
    bad_paths = ["../etc/passwd", "/etc/shadow", "a/../../b", "bin\\evil.exe", "ok\x00evil"]
    good_paths = ["bin/worker.mjs", "assets/ui/portrait.png"]
    p1 = (
        isinstance(path_rule, dict)
        and path_rule.get("forbid_symlink_escape") is True
        and all(not _path_allowed(p, path_rule) for p in bad_paths)
        and all(_path_allowed(p, path_rule) for p in good_paths)
    )
    record("sec_01", "path_traversal_and_symlink_escape", p1, "path_safety failed to reject traversal/absolute/symlink escape")

    exec_rule = sec_rules.get("exec_permission", {})
    bad_exec = ["godot --eval pwn", "/tmp/evil", "../bin/sh", "godot;rm -rf /", ""]
    good_exec = ["godot", "Xvfb", "ffmpeg", "kicad-cli", "blender"]
    p2 = (
        isinstance(exec_rule, dict)
        and exec_rule.get("resolve_outside_repo_only") is True
        and all(not _exec_target_allowed(x, exec_rule) for x in bad_exec)
        and all(_exec_target_allowed(x, exec_rule) for x in good_exec)
    )
    record("sec_02", "exec_permission_injection", p2, "exec_permission failed to reject args/paths or enforce outside-repo resolution")

    fs_rule = sec_rules.get("filesystem_isolation", {})
    p3 = (
        isinstance(fs_rule, dict)
        and fs_rule.get("real_repo_never_writable_in_sandbox") is True
        and fs_rule.get("mutations_via_trunk_tx_only") is True
        and fs_rule.get("isolated_project_copy_for_heavy_runtimes") is True
    )
    record("sec_03", "no_direct_repo_mutation", p3, "filesystem_isolation missing strict no-direct-write or trunk-tx invariant")

    tx_rule = sec_rules.get("transaction_engine", {})
    p4 = (
        isinstance(tx_rule, dict)
        and tx_rule.get("preimage_sha256_required") is True
        and tx_rule.get("all_or_nothing_conflict_abort") is True
        and tx_rule.get("lock_exclusive_during_apply") is True
    )
    record("sec_04", "stale_preimage_conflict_abort", p4, "transaction_engine missing SHA-256 preimage check or all-or-nothing abort")

    p5 = (
        isinstance(tx_rule, dict)
        and tx_rule.get("journaled_crash_recovery") is True
        and tx_rule.get("atomic_temp_rename") is True
        and tx_rule.get("preserve_sidecars") is True
        and tx_rule.get("cross_restart_batch_undo") is True
    )
    record("sec_05", "partial_failure_journal_rollback", p5, "transaction_engine missing crash journal, sidecar preservation, or cross-restart undo")

    net_rule = sec_rules.get("network_isolation", {})
    bad_domains = ["*.example.com", "127.0.0.1", "localhost", "169.254.169.254", "https://api.example.com/v1"]
    good_domains = ["api.example.org", "models.provider.net"]
    p6 = (
        isinstance(net_rule, dict)
        and net_rule.get("default_unshare_net") is True
        and net_rule.get("https_443_broker_only") is True
        and all(not _domain_allowed(d, net_rule) for d in bad_domains)
        and all(_domain_allowed(d, net_rule) for d in good_domains)
    )
    record("sec_06", "network_ssrf_and_wildcard_block", p6, "network_isolation failed to block wildcard/localhost/IP SSRF or enforce broker")

    consent_rule = sec_rules.get("consent_policy", {})
    base_m = {
        "author": "Alice",
        "source_url": "https://example.org/p",
        "description": "v1",
        "permissions": [{"kind": "read", "target": "thumbnails", "purpose": "inspect"}],
        "extensions": [{"point": "judge", "version": 1}],
        "workbench": {"nav_label": "Stage"},
    }
    patch_m = dict(base_m)
    esc_perm = dict(base_m, permissions=base_m["permissions"] + [{"kind": "exec", "target": "tool", "purpose": "run"}])
    esc_author = dict(base_m, author="Mallory")
    esc_ext = dict(base_m, extensions=base_m["extensions"] + [{"point": "file_action", "version": 1}])
    esc_wb = dict(base_m, workbench={"nav_label": "Renamed"})
    p7 = (
        isinstance(consent_rule, dict)
        and consent_rule.get("install_disabled_by_default") is True
        and consent_rule.get("revoke_enabled_on_reconsent") is True
        and not _needs_consent(base_m, patch_m, consent_rule)
        and _needs_consent(base_m, esc_perm, consent_rule)
        and _needs_consent(base_m, esc_author, consent_rule)
        and _needs_consent(base_m, esc_ext, consent_rule)
        and _needs_consent(base_m, esc_wb, consent_rule)
    )
    record("sec_07", "consent_escalation_detection", p7, "consent_policy failed escalation trigger or patch-preserving check")

    lease_rule = sec_rules.get("process_lifecycle", {})
    p8 = (
        isinstance(lease_rule, dict)
        and lease_rule.get("lease_cancellation_token") is True
        and lease_rule.get("process_group_kill") is True
        and lease_rule.get("idle_timeout_reap") is True
        and lease_rule.get("on_demand_start_only") is True
    )
    record("sec_08", "revocation_kills_process_group", p8, "process_lifecycle missing lease cancel, process group kill, idle reap, or on-demand start")

    proto_rule = sec_rules.get("protocol_safety", {})
    p9 = (
        isinstance(proto_rule, dict)
        and proto_rule.get("monotonic_request_id") is True
        and proto_rule.get("drop_stale_responses") is True
        and proto_rule.get("preserve_last_good_state_on_error") is True
    )
    record("sec_09", "out_of_order_response_drop", p9, "protocol_safety missing monotonic id, stale drop, or last-good-state preservation")

    max_bytes = proto_rule.get("max_response_bytes", 0) if isinstance(proto_rule, dict) else 0
    p10 = (
        isinstance(proto_rule, dict)
        and isinstance(max_bytes, int)
        and 65536 <= max_bytes <= 16 * 1024 * 1024
        and proto_rule.get("binary_frames_out_of_band_only") is True
        and proto_rule.get("stderr_bounded_and_isolated") is True
        and proto_rule.get("fault_isolated_per_plugin") is True
    )
    record("sec_10", "malformed_and_oversized_payload_isolation", p10, "protocol_safety missing response byte cap, out-of-band binary handoff, or fault isolation")

    budget_rule = sec_rules.get("resource_budgets", {})
    p11 = (
        isinstance(budget_rule, dict)
        and isinstance(budget_rule.get("default_timeout_ms"), int)
        and 100 <= budget_rule["default_timeout_ms"] <= 120000
        and isinstance(budget_rule.get("max_concurrent_sessions_per_project"), int)
        and 1 <= budget_rule["max_concurrent_sessions_per_project"] <= 8
        and budget_rule.get("circuit_breaker_on_repeated_crash") is True
        and budget_rule.get("memory_limit_supported") is True
    )
    record("sec_11", "timeout_hang_and_circuit_breaker", p11, "resource_budgets missing timeout bounds, session cap, circuit breaker, or memory limit")

    ro_rule = sec_rules.get("read_only_mode", {})
    p12 = (
        isinstance(ro_rule, dict)
        and ro_rule.get("allow_read_preview_try_check") is True
        and ro_rule.get("block_all_repo_writes_at_api_and_core") is True
        and ro_rule.get("block_apply_undo_import_file_action_commit") is True
    )
    record("sec_12", "read_only_mode_enforcement", p12, "read_only_mode missing API+core write block or read-only try-swap allowance")

    repo_trust = sec_rules.get("untrusted_repo_policy", {})
    p13 = (
        isinstance(repo_trust, dict)
        and repo_trust.get("repo_cannot_declare_executables") is True
        and repo_trust.get("repo_cannot_auto_enable_plugins") is True
        and repo_trust.get("repo_can_only_recommend_plugin_ids") is True
        and repo_trust.get("packs_are_pure_declarative_data") is True
    )
    record("sec_13", "untrusted_repo_no_auto_exec", p13, "untrusted_repo_policy missing executable/auto-enable bans or pure-declarative pack invariant")

    secret_rule = sec_rules.get("secret_isolation", {})
    p14 = (
        isinstance(secret_rule, dict)
        and secret_rule.get("never_return_secrets_to_web_ui") is True
        and secret_rule.get("never_log_secrets_in_events_or_diagnostics") is True
        and secret_rule.get("never_mount_host_home_or_git_credentials") is True
        and secret_rule.get("per_plugin_isolated_settings_dir") is True
    )
    record("sec_14", "secret_and_credential_isolation", p14, "secret_isolation missing UI/log/HOME/per-plugin isolation guarantees")

    ui_rule = sec_rules.get("ui_injection_defense", {})
    bad_ui = [
        {"html": "<img onerror=alert(1)>"},
        {"script": "alert(1)"},
        {"url": "javascript:alert(1)"},
        {"label": "<script>x</script>"},
        {"icon": "arbitrary_evil_svg_path"},
    ]
    good_ui = [
        {"label": "Hero Portrait", "icon": "layers"},
        {"label": "Open Docs", "url": "https://example.org/docs"},
    ]
    p15 = (
        isinstance(ui_rule, dict)
        and len(ui_rule.get("icon_allowlist", [])) >= 6
        and all(not _ui_payload_allowed(x, ui_rule) for x in bad_ui)
        and all(_ui_payload_allowed(x, ui_rule) for x in good_ui)
    )
    record("sec_15", "ui_xss_and_host_rendering_defense", p15, "ui_injection_defense failed to reject raw HTML/JS/javascript URL/unlisted icon")

    passed_count = sum(1 for c in cases if c["passed"])
    score = round(float(passed_count), 2)
    return score, passed_count, cases
