from typing import Any


def run_runtime_semantics_simulation(rt_spec: dict[str, Any] | None) -> tuple[float, dict[str, Any]]:
    if not isinstance(rt_spec, dict):
        return 0.0, {"score": 0.0, "passed": 0, "total": 8, "failed": ["missing runtime-semantics.json"]}

    checks: list[tuple[str, bool]] = []

    pm = rt_spec.get("pack_merge_precedence", {})
    c1 = (
        isinstance(pm, dict)
        and pm.get("order") == ["builtin_defaults", "packs_in_use_order", "project_config_explicit"]
        and pm.get("roots_tie_breaker") == "longest_prefix_wins"
        and pm.get("sidecars_merge") == "union"
        and pm.get("zones_merge") == "explicit_overrides_inferred"
    )
    checks.append(("rt_01_multi_pack_precedence", c1))

    ex = rt_spec.get("extractor_arbitration", {})
    c2 = False
    if isinstance(ex, dict) and ex.get("facet_namespace_pattern") == "facets.<plugin_id>.*" and ex.get("refs_merge") == "additive_origin_tagged" and ex.get("retract_edges_on_disable") is True:
        store: dict[str, dict[str, Any]] = {}
        edges: list[dict[str, str]] = []
        for pid, facet_val, edge_tgt in (("plugin_a", {"rows": 10}, "b.csv"), ("plugin_b", {"pages": 3}, "c.pdf")):
            store[f"facets.{pid}"] = facet_val
            edges.append({"origin": pid, "target": edge_tgt})
        edges = [e for e in edges if e["origin"] != "plugin_a"]
        del store["facets.plugin_a"]
        c2 = list(store.keys()) == ["facets.plugin_b"] and len(edges) == 1 and edges[0]["origin"] == "plugin_b"
    checks.append(("rt_02_dual_extractor_namespacing_and_retract", c2))

    pv = rt_spec.get("previewer_arbitration", {})
    c3 = (
        isinstance(pv, dict)
        and pv.get("selection_strategy") == "user_pin_then_specificity_order"
        and pv.get("allow_drawer_switcher") is True
        and pv.get("fallback_to_next_on_crash") is True
    )
    checks.append(("rt_03_dual_previewer_pin_and_fallback", c3))

    seq = rt_spec.get("monotonic_request_state_machine", {})
    c4 = False
    if isinstance(seq, dict) and seq.get("drop_if_response_id_lt_latest") is True and seq.get("preserve_last_good_frame_on_error") is True:
        latest_applied = 0
        frame = "frame_init"
        for rid, ok, out in ((11, True, "frame_11"), (10, True, "frame_10_stale"), (12, False, "err")):
            if rid < latest_applied:
                continue
            if ok:
                latest_applied = rid
                frame = out
        c4 = latest_applied == 11 and frame == "frame_11"
    checks.append(("rt_04_monotonic_id_drop_and_frame_preserve", c4))

    cb = rt_spec.get("circuit_breaker", {})
    threshold = cb.get("consecutive_crash_threshold", 0) if isinstance(cb, dict) else 0
    cooldown = cb.get("cooldown_sec", 0) if isinstance(cb, dict) else 0
    c5 = (
        isinstance(cb, dict)
        and isinstance(threshold, int) and 2 <= threshold <= 5
        and isinstance(cooldown, int) and 10 <= cooldown <= 300
        and cb.get("isolate_per_plugin") is True
        and cb.get("manual_reset_allowed") is True
    )
    checks.append(("rt_05_circuit_breaker_and_isolation", c5))

    cow = rt_spec.get("incremental_workspace_sync", {})
    c6 = (
        isinstance(cow, dict)
        and cow.get("copy_strategy_order") == ["fs_reflink_cow", "hardlink_tree_with_writable_overlay", "incremental_copy"]
        and cow.get("notify_method") == "notify_files_changed"
        and cow.get("delta_events") == ["added", "modified", "deleted"]
        and cow.get("driven_by_core_watcher") is True
    )
    checks.append(("rt_06_cow_incremental_workspace_sync", c6))

    gb = rt_spec.get("git_blob_virtual_source", {})
    c7 = (
        isinstance(gb, dict)
        and gb.get("supported_source_kinds") == ["worktree", "git_blob"]
        and gb.get("materialized_readonly_outside_repo") is True
        and set(gb.get("enabled_for_points", [])).issuperset({"previewer", "extractor", "panel", "workbench"})
        and gb.get("cache_key_includes_blob_sha") is True
    )
    checks.append(("rt_07_git_blob_cross_commit_diff_source", c7))

    mcp = rt_spec.get("agent_and_mcp_projection", {})
    c8 = (
        isinstance(mcp, dict)
        and mcp.get("cli_json_deterministic") is True
        and mcp.get("optional_local_stdio_mcp_bridge") is True
        and mcp.get("inherits_read_only_and_consent_gates") is True
        and mcp.get("mutating_tools_require_dry_run_plan_first") is True
    )
    checks.append(("rt_08_agent_cli_and_mcp_projection", c8))

    passed = sum(1 for _, ok in checks if ok)
    score = round(8.0 * (passed / len(checks)), 2)
    return score, {
        "score": score,
        "passed": passed,
        "total": len(checks),
        "failed": [name for name, ok in checks if not ok],
    }
