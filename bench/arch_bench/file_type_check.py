from pathlib import Path
from typing import Any

from .extended_fixtures import evaluate_logical_families
from .fixtures import RepoFixtureSpec
from .pack_sim import load_all_packs

REQUIRED_FILE_TYPE_FAMILIES = (
    "2d_raster_layered_gpu",
    "3d_cad_shaders_scenes",
    "audio_video_motion",
    "typography_fonts",
    "docs_typesetting_office_diagrams",
    "tabular_db_notebooks_ml_weights",
    "api_schema_iac_contracts",
    "localization_content_tables",
    "packages_sbom_certs_binaries",
    "cross_file_logical_families",
)


def evaluate_file_type_matrix(
    repo_root: Path,
    ft_doc: dict[str, Any] | None,
    all_materialized: dict[str, tuple[RepoFixtureSpec, Path]],
    validated_plugins: list[Any],
) -> tuple[float, dict[str, Any]]:
    packs, _ = load_all_packs(repo_root)
    valid_packs = [p for p in packs if not p.errors]
    fam_count, fam_names = evaluate_logical_families(valid_packs, all_materialized)
    logical_score = 4.0 * min(1.0, fam_count / 6.0)

    if not isinstance(ft_doc, dict):
        return round(logical_score, 2), {
            "score": round(logical_score, 2),
            "families_covered": 0,
            "missing_families": list(REQUIRED_FILE_TYPE_FAMILIES),
            "logical_families_matched": fam_names,
            "issues": ["missing file-type-matrix.json"],
        }

    all_fixture_files: set[str] = set()
    for spec, _ in all_materialized.values():
        all_fixture_files.update(spec.files.keys())
    vp_ids = {vp.id for vp in validated_plugins}

    entries = ft_doc.get("file_type_families", [])
    by_id: dict[str, dict[str, Any]] = {}
    for e in entries if isinstance(entries, list) else []:
        if isinstance(e, dict) and isinstance(e.get("id"), str):
            by_id[e["id"]] = e

    matrix_pts = 0.0
    covered = 0
    missing: list[str] = []
    issues: list[str] = []

    for fid in REQUIRED_FILE_TYPE_FAMILIES:
        entry = by_id.get(fid)
        if not entry:
            missing.append(fid)
            continue
        exts = entry.get("extensions", [])
        sniff = entry.get("sniff_strategy", {})
        routing = entry.get("capability_routing", {})
        safety = entry.get("large_binary_safety", {})
        examples = entry.get("verified_fixture_examples", [])

        exts_ok = isinstance(exts, list) and len(exts) >= 2
        sniff_ok = (
            isinstance(sniff, dict)
            and isinstance(sniff.get("magic_or_mime"), str)
            and len(sniff["magic_or_mime"].strip()) >= 6
            and isinstance(sniff.get("fallback_coarse_kind"), str)
        )
        routing_ok = (
            isinstance(routing, dict)
            and isinstance(routing.get("trunk_native"), str)
            and isinstance(routing.get("pack_declarative"), str)
            and isinstance(routing.get("plugin_points"), list)
            and len(routing["plugin_points"]) >= 1
            and isinstance(routing.get("plugin_ids"), list)
            and any(pid in vp_ids for pid in routing["plugin_ids"])
        )
        safety_ok = (
            isinstance(safety, dict)
            and isinstance(safety.get("max_inline_read_bytes"), int)
            and 4096 <= safety["max_inline_read_bytes"] <= 16 * 1024 * 1024
            and safety.get("header_or_stream_only_for_large_files") is True
            and isinstance(safety.get("git_blob_diff_supported"), bool)
        )
        examples_ok = (
            isinstance(examples, list)
            and len(examples) >= 1
            and all(isinstance(p, str) and p in all_fixture_files for p in examples)
        )

        if exts_ok and sniff_ok and routing_ok and safety_ok and examples_ok:
            matrix_pts += 1.40
            covered += 1
        else:
            bad = []
            if not exts_ok:
                bad.append("extensions")
            if not sniff_ok:
                bad.append("sniff")
            if not routing_ok:
                bad.append("routing/plugin_ids")
            if not safety_ok:
                bad.append("large_binary_safety")
            if not examples_ok:
                bad.append("verified_fixture_examples")
            issues.append(f"{fid}: invalid {', '.join(bad)}")

    registry_rules = ft_doc.get("trunk_capability_registry", {})
    reg_ok = (
        isinstance(registry_rules, dict)
        and registry_rules.get("magic_sniff_before_extension_trust") is True
        and registry_rules.get("never_load_full_model_weights_in_ram") is True
        and registry_rules.get("private_keys_never_indexed_or_previewed") is True
        and registry_rules.get("pack_kinds_extend_without_trunk_recompile") is True
    )
    reg_pts = 2.0 if reg_ok else 0.0

    total = round(min(20.0, matrix_pts + reg_pts + logical_score), 2)
    return total, {
        "score": total,
        "families_covered": covered,
        "missing_families": missing,
        "logical_families_matched": fam_names,
        "registry_invariants_ok": reg_ok,
        "issues": issues[:8],
    }
