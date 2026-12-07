import json
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

from .contract_check import evaluate_contracts_and_crates
from .extended_fixtures import evaluate_extended_archetypes, materialize_extended_fixtures
from .file_type_check import REQUIRED_FILE_TYPE_FAMILIES, evaluate_file_type_matrix
from .fixtures import materialize_fixtures
from .live_conformance import run_live_conformance_suite
from .pack_sim import evaluate_packs_against_repos
from .runtime_sim import run_runtime_semantics_simulation
from .security_suite import run_security_suite
from .spec_validator import (
    check_zero_comments,
    evaluate_ecosystem_and_repo_workflows,
    evaluate_iec_architecture,
    evaluate_plan_grounding,
    evaluate_trunk_strength,
    load_json_optional,
    scan_trunk_leaks,
    validate_plugin_blueprints,
)
from .tx_sim import run_tx_engine_simulation


def _run_cargo_trunk_test(repo_root: Path) -> tuple[bool, str]:
    proc = subprocess.run(
        ["cargo", "test", "-p", "repograph-core", "--test", "trunk", "--quiet"],
        cwd=repo_root,
        capture_output=True,
        text=True,
        timeout=120,
    )
    return proc.returncode == 0, (proc.stdout + proc.stderr).strip()


def _evaluate_deep_synthesis(
    repo_root: Path,
    roadmap_doc: dict[str, Any] | None,
    tx_doc: dict[str, Any] | None,
    rt_doc: dict[str, Any] | None,
    crate_doc: dict[str, Any] | None,
    plan_detail: dict[str, Any],
    ts_leaks: list[str],
) -> tuple[float, dict[str, Any]]:
    approved_ok = False
    if isinstance(roadmap_doc, dict):
        approved = roadmap_doc.get("approved_user_decisions", [])
        approved_ok = (
            isinstance(approved, list)
            and len(approved) >= 5
            and all(
                isinstance(d, dict)
                and isinstance(d.get("id"), str)
                and isinstance(d.get("choice"), str)
                and d.get("approved") is True
                for d in approved
            )
        )
    dec_pts = 2.0 if approved_ok else 0.0

    docs_dir = repo_root / "docs"
    md_files = sorted(docs_dir.rglob("*.md")) if docs_dir.is_dir() else []
    combined_md = "\n".join(f.read_text(encoding="utf-8") for f in md_files)
    impl_guide_exists = (docs_dir / "architecture" / "implementation-guide.md").is_file()

    required_tokens = list(REQUIRED_FILE_TYPE_FAMILIES) + [
        "11_hybrid_fullstack_game",
        "12_data_engineering_dbt_sql",
        "13_devops_gitops_k8s",
        "14_security_compliance_oss_sdk",
        "git_blob",
        "notify_files_changed",
        "[[families]]",
        "ref-inspector-py",
        "ref-action-node",
        "extensions-v2.ts",
    ]
    missing_tokens = [t for t in required_tokens if t not in combined_md]
    doc_pts = (0.5 if impl_guide_exists else 0.0) + 1.5 * ((len(required_tokens) - len(missing_tokens)) / len(required_tokens))

    v2_leaks: list[str] = list(ts_leaks)
    for name, doc in (
        ("tx-engine-spec.json", tx_doc),
        ("runtime-semantics.json", rt_doc),
        ("crate-architecture.json", crate_doc),
    ):
        if doc is not None:
            v2_leaks.extend(scan_trunk_leaks(doc, name))

    has_v2_specs = tx_doc is not None and rt_doc is not None and crate_doc is not None
    broken_links = plan_detail.get("broken_links", [])
    purity_pts = 2.0 if (has_v2_specs and not v2_leaks and not broken_links) else 0.0

    total = round(min(6.0, dec_pts + doc_pts + purity_pts), 2)
    return total, {
        "score": total,
        "approved_5_decisions": approved_ok,
        "impl_guide_exists": impl_guide_exists,
        "missing_doc_tokens": missing_tokens[:10],
        "v2_trunk_leaks": v2_leaks,
    }


def main() -> int:
    repo_root = Path(__file__).resolve().parent.parent.parent
    arch_dir = repo_root / "docs" / "architecture"
    parse_errors: list[str] = []

    cargo_ok, cargo_out = _run_cargo_trunk_test(repo_root)
    if not cargo_ok:
        print("FATAL: cargo test -p repograph-core --test trunk failed:", file=sys.stderr)
        print(cargo_out, file=sys.stderr)
        return 1

    zero_comments_ok, comment_violations = check_zero_comments(repo_root)
    if not zero_comments_ok:
        print("FATAL: code comment rule violated:", file=sys.stderr)
        for v in comment_violations[:20]:
            print(f"  {v}", file=sys.stderr)
        return 1

    trunk_doc = load_json_optional(arch_dir / "trunk-primitives.json", parse_errors, repo_root)
    ext_points_doc = load_json_optional(arch_dir / "extension-points.json", parse_errors, repo_root)
    compat_doc = load_json_optional(arch_dir / "compatibility-policy.json", parse_errors, repo_root)
    sec_doc = load_json_optional(arch_dir / "security-rules.json", parse_errors, repo_root)
    pipelines_doc = load_json_optional(arch_dir / "pipelines.json", parse_errors, repo_root)
    roadmap_doc = load_json_optional(arch_dir / "roadmap.json", parse_errors, repo_root)
    ft_doc = load_json_optional(arch_dir / "file-type-matrix.json", parse_errors, repo_root)
    tx_doc = load_json_optional(arch_dir / "tx-engine-spec.json", parse_errors, repo_root)
    rt_doc = load_json_optional(arch_dir / "runtime-semantics.json", parse_errors, repo_root)
    crate_doc = load_json_optional(arch_dir / "crate-architecture.json", parse_errors, repo_root)

    with tempfile.TemporaryDirectory(prefix="repograph-arch-bench-") as tmp:
        tmp_path = Path(tmp)
        materialized = materialize_fixtures(tmp_path)
        ext_materialized = materialize_extended_fixtures(tmp_path)
        all_materialized = {**materialized, **ext_materialized}

        pack_results, pack_summary = evaluate_packs_against_repos(repo_root, materialized)
        parse_errors.extend(pack_summary["parse_errors"])

        validated_plugins, plugin_issues = validate_plugin_blueprints(
            repo_root, ext_points_doc, all_materialized, parse_errors
        )

        if parse_errors:
            print("FATAL: syntax/parse errors in architecture specs:", file=sys.stderr)
            for err in parse_errors[:20]:
                print(f"  {err}", file=sys.stderr)
            return 1

        repo_cov_score, eco_score, arch_covered, eco_detail = evaluate_ecosystem_and_repo_workflows(
            materialized, pack_results, validated_plugins
        )
        trunk_score, trunk_detail = evaluate_trunk_strength(
            repo_root, trunk_doc, ext_points_doc, compat_doc, sec_doc, validated_plugins, cargo_ok
        )
        iec_score, iec_detail = evaluate_iec_architecture(
            repo_root,
            ext_points_doc,
            compat_doc,
            pipelines_doc,
            validated_plugins,
            pack_summary["builtin_compat_ok"],
            all_materialized,
        )
        sec_score, sec_passed, sec_cases = run_security_suite(sec_doc, ext_points_doc, compat_doc)
        plan_score, plan_detail = evaluate_plan_grounding(
            repo_root, trunk_doc, ext_points_doc, roadmap_doc, pipelines_doc, validated_plugins, materialized, zero_comments_ok
        )

        seg1_total = round(
            repo_cov_score + trunk_score + iec_score + sec_score + eco_score + plan_score,
            2,
        )
        seg1_gate_score = round(15.0 * (seg1_total / 100.0), 2)

        ft_score, ft_detail = evaluate_file_type_matrix(repo_root, ft_doc, all_materialized, validated_plugins)
        ext_arch_score, ext_arch_detail = evaluate_extended_archetypes(repo_root, ext_materialized, validated_plugins)
        tx_score, tx_detail = run_tx_engine_simulation(tx_doc)
        rt_score, rt_detail = run_runtime_semantics_simulation(rt_doc)
        live_tx_rt_score = round(tx_score + rt_score, 2)
        contract_score, contract_detail = evaluate_contracts_and_crates(repo_root, crate_doc, ext_points_doc)
        live_conf_score, live_conf_detail = run_live_conformance_suite(repo_root, ext_points_doc, tx_doc)
        synth_score, synth_detail = _evaluate_deep_synthesis(
            repo_root, roadmap_doc, tx_doc, rt_doc, crate_doc, plan_detail, contract_detail["ts_leaks"]
        )

    v2_total = round(
        seg1_gate_score + ft_score + ext_arch_score + live_tx_rt_score + contract_score + live_conf_score + synth_score,
        2,
    )
    total_trunk_leaks = trunk_detail["trunk_leaks"] + len(synth_detail["v2_trunk_leaks"])
    total_archetypes_covered = arch_covered + ext_arch_detail["ext_archetypes_covered"]

    summary = {
        "arch_v2_ceiling_score": v2_total,
        "seg1_ceiling_score": seg1_total,
        "segment2_suites": {
            "seg1_regression_gate": {"score": seg1_gate_score, "max": 15.0, "seg1_total": seg1_total},
            "file_type_matrix": {"max": 20.0, **ft_detail},
            "extended_archetypes": {"max": 15.0, **ext_arch_detail},
            "live_tx_and_runtime": {"score": live_tx_rt_score, "max": 18.0, "tx": tx_detail, "runtime": rt_detail},
            "contracts_and_crates": {"max": 14.0, **contract_detail},
            "live_conformance": {"max": 12.0, **live_conf_detail},
            "deep_synthesis": {"max": 6.0, **synth_detail},
        },
        "plugin_issues": plugin_issues[:8],
    }
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    print(f"METRIC arch_v2_ceiling_score={v2_total:.2f}")
    print(f"METRIC seg1_regression_score={seg1_gate_score:.2f}")
    print(f"METRIC file_type_matrix_score={ft_score:.2f}")
    print(f"METRIC extended_archetypes_score={ext_arch_score:.2f}")
    print(f"METRIC live_tx_and_runtime_score={live_tx_rt_score:.2f}")
    print(f"METRIC contract_and_crate_score={contract_score:.2f}")
    print(f"METRIC live_conformance_score={live_conf_score:.2f}")
    print(f"METRIC deep_synthesis_score={synth_score:.2f}")
    print(f"METRIC total_archetypes_covered={total_archetypes_covered}")
    print(f"METRIC file_type_families_covered={ft_detail['families_covered']}")
    print(f"METRIC live_conformance_passed={live_conf_detail['passed']}")
    print(f"METRIC total_trunk_leaks={total_trunk_leaks}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
