import json
import re
import tomllib
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import unquote

from .fixtures import RepoFixtureSpec
from .schema_check import is_valid_schema_object, validate_instance

FORBIDDEN_TRUNK_TOKENS = (
    "ternline-atlas",
    "ternline",
    "field-atlas",
    "station-signal",
    "godot",
    "gdscript",
    "tscn",
    "res://",
    "project.godot",
    "unity3d",
    "unreal",
    "ue5",
    "bevy",
    "cocos",
    "storybook",
    "nextjs",
    "reactjs",
    "figma",
    "blender",
    "kicad",
    "pytorch",
    "huggingface",
    "jupyter",
    "flutter",
    "xcode",
    "xcassets",
    "openrouter",
    "openai",
    "anthropic",
    "steam",
    "omp-tasks",
    "task.md",
    ".tasks",
)

REQUIRED_TRUNK_PILLARS = (
    "file_capability_index",
    "reference_dependency_graph",
    "atomic_tx_engine",
    "derived_artifact_cache",
    "plugin_runtime_supervisor",
    "capability_sandbox_governance",
    "host_ui_surface_system",
    "agent_cli_automation",
)

EXISTING_MANIFEST_POINTS = ("judge", "previewer", "importer", "panel", "file_action")
TARGET_EXTENSION_POINTS = (
    "judge",
    "previewer",
    "importer",
    "panel",
    "file_action",
    "workbench",
    "extractor",
    "check",
)

REQUIRED_PARADIGMS = (
    "live_stage_workbench",
    "format_preview_extract",
    "transactional_transform",
    "semantic_judge_check",
    "ecosystem_importer_suite",
)

REQUIRED_PLATFORMS = (
    "linux",
    "macos",
    "windows",
    "headless_ci",
    "offline_airgapped",
    "read_only",
)


@dataclass
class ValidatedPlugin:
    id: str
    manifest: dict[str, Any]
    blueprint: dict[str, Any]
    points: set[str]
    archetypes: set[str]
    paradigm: str
    runtime: str
    wrapping_tools: list[str]
    estimated_loc: int
    referenced_files_by_repo: dict[str, set[str]] = field(default_factory=dict)
    referenced_files_by_repo_point: dict[tuple[str, str], set[str]] = field(default_factory=dict)
    mutation_methods_by_repo: dict[str, set[str]] = field(default_factory=dict)


def load_json_optional(path: Path, parse_errors: list[str], repo_root: Path) -> dict[str, Any] | None:
    if not path.is_file():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            parse_errors.append(f"{path.relative_to(repo_root)}: top-level JSON must be object")
            return None
        return data
    except Exception as exc:
        parse_errors.append(f"{path.relative_to(repo_root)}: JSON parse error: {exc}")
        return None


def scan_trunk_leaks(obj: Any, source_name: str) -> list[str]:
    text = json.dumps(obj, ensure_ascii=False).lower()
    leaks: list[str] = []
    for token in FORBIDDEN_TRUNK_TOKENS:
        if any(ch in token for ch in ("://", ".", "-")):
            hit = token in text
        else:
            hit = re.search(rf"(?<![a-z0-9]){re.escape(token)}(?![a-z0-9])", text) is not None
        if hit:
            leaks.append(f"{source_name}: forbidden trunk token {token!r}")
    return leaks


def _validate_manifest_dict(m: dict[str, Any], known_points: set[str], known_perm_kinds: set[str]) -> list[str]:
    errs: list[str] = []
    for req in ("id", "name", "description", "author", "version", "api_version", "extensions", "permissions"):
        if req not in m:
            errs.append(f"missing required manifest key {req!r}")
    if errs:
        return errs
    pid = m["id"]
    if not isinstance(pid, str) or not (1 <= len(pid) <= 64) or not re.fullmatch(r"[A-Za-z0-9_-]+", pid):
        errs.append(f"invalid plugin id {pid!r}")
    for field_name in ("name", "description", "author", "version"):
        val = m[field_name]
        if not isinstance(val, str) or not val.strip() or any(ord(c) < 32 for c in val):
            errs.append(f"invalid text field {field_name!r}")
    if not isinstance(m["api_version"], int) or m["api_version"] < 1:
        errs.append("api_version must be integer >= 1")
    exts = m["extensions"]
    if not isinstance(exts, list) or not exts:
        errs.append("extensions must be non-empty list")
    else:
        seen_ext: set[tuple[str, int]] = set()
        for e in exts:
            if not isinstance(e, dict) or not isinstance(e.get("point"), str) or not isinstance(e.get("version"), int):
                errs.append("invalid extension entry")
                continue
            if e["point"] not in known_points:
                errs.append(f"unknown extension point {e['point']!r}")
            key = (e["point"], e["version"])
            if key in seen_ext:
                errs.append(f"duplicate extension {key}")
            seen_ext.add(key)
    perms = m["permissions"]
    if not isinstance(perms, list):
        errs.append("permissions must be list")
    else:
        for p in perms:
            if not isinstance(p, dict):
                errs.append("permission entry must be object")
                continue
            if p.get("kind") not in known_perm_kinds:
                errs.append(f"unknown permission kind {p.get('kind')!r}")
            for k in ("target", "purpose"):
                if not isinstance(p.get(k), str) or not p[k].strip():
                    errs.append(f"permission missing {k!r}")
            if p.get("kind") == "exec":
                tgt = p.get("target", "")
                if not re.fullmatch(r"[A-Za-z0-9._-]+", tgt):
                    errs.append(f"unsafe exec target {tgt!r}")
            if p.get("kind") == "network":
                tgt = p.get("target", "")
                if "*" in tgt or "/" in tgt or ":" in tgt or tgt in ("localhost", "127.0.0.1"):
                    errs.append(f"unsafe network domain {tgt!r}")
    prog = m.get("program")
    if prog is not None:
        if not isinstance(prog, str) or not prog.strip() or "\\" in prog or prog.startswith("/") or ".." in prog.split("/"):
            errs.append(f"unsafe program path {prog!r}")
    timeout_ms = m.get("timeout_ms", 15000)
    if not isinstance(timeout_ms, int) or not (100 <= timeout_ms <= 120000):
        errs.append(f"timeout_ms out of bounds: {timeout_ms}")
    return errs


def _collect_strings(obj: Any, acc: set[str]) -> None:
    if isinstance(obj, str):
        acc.add(obj)
    elif isinstance(obj, list):
        for x in obj:
            _collect_strings(x, acc)
    elif isinstance(obj, dict):
        for v in obj.values():
            _collect_strings(v, acc)


def validate_plugin_blueprints(
    repo_root: Path,
    ext_points_doc: dict[str, Any] | None,
    materialized: dict[str, tuple[RepoFixtureSpec, Path]],
    parse_errors: list[str],
) -> tuple[list[ValidatedPlugin], list[str]]:
    plugins_dir = repo_root / "docs" / "architecture" / "plugins"
    if not plugins_dir.is_dir() or not isinstance(ext_points_doc, dict):
        return [], []
    points_map: dict[str, dict[str, Any]] = {}
    for ep in ext_points_doc.get("extension_points", []):
        if isinstance(ep, dict) and isinstance(ep.get("id"), str):
            points_map[ep["id"]] = ep
    known_points = set(points_map.keys()) | set(EXISTING_MANIFEST_POINTS)
    known_perm_kinds = set(ext_points_doc.get("permission_kinds", ["read", "network", "cost", "exec", "gpu", "stage_write"]))

    validated: list[ValidatedPlugin] = []
    issues: list[str] = []
    fingerprints: set[tuple[str, tuple[str, ...], tuple[str, ...]]] = set()

    for sub in sorted(plugins_dir.iterdir()):
        if not sub.is_dir():
            continue
        toml_path = sub / "plugin.toml"
        bp_path = sub / "blueprint.json"
        if not toml_path.is_file() or not bp_path.is_file():
            issues.append(f"plugin {sub.name}: requires both plugin.toml and blueprint.json")
            continue
        try:
            manifest = tomllib.loads(toml_path.read_text(encoding="utf-8"))
        except Exception as exc:
            parse_errors.append(f"{toml_path.relative_to(repo_root)}: TOML parse error: {exc}")
            continue
        bp = load_json_optional(bp_path, parse_errors, repo_root)
        if bp is None:
            continue

        errs = _validate_manifest_dict(manifest, known_points, known_perm_kinds)
        if manifest.get("id") != sub.name:
            errs.append(f"manifest id {manifest.get('id')!r} != directory name {sub.name!r}")
        if bp.get("plugin_id") != manifest.get("id"):
            errs.append("blueprint.plugin_id must match plugin.toml id")
        if bp.get("requires_trunk_changes") is not False:
            errs.append("blueprint must assert requires_trunk_changes == false")
        if bp.get("direct_repo_write") is not False:
            errs.append("blueprint must assert direct_repo_write == false")

        paradigm = bp.get("paradigm", "")
        if paradigm not in REQUIRED_PARADIGMS:
            errs.append(f"invalid paradigm {paradigm!r}")
        runtime = bp.get("runtime", "")
        if not isinstance(runtime, str) or not runtime.strip():
            errs.append("missing runtime")
        wrapping_tools = bp.get("wrapping_tools", [])
        if not isinstance(wrapping_tools, list):
            errs.append("wrapping_tools must be list")
        est_loc = bp.get("estimated_loc", 0)
        if not isinstance(est_loc, int) or est_loc <= 0:
            errs.append("estimated_loc must be positive int")
        failures = bp.get("failure_fallbacks", [])
        if not isinstance(failures, list) or len(failures) < 2:
            errs.append("must declare at least 2 concrete failure_fallbacks")

        archetypes = bp.get("target_archetypes", [])
        if not isinstance(archetypes, list) or not archetypes or not all(a in materialized for a in archetypes):
            errs.append(f"invalid target_archetypes {archetypes!r}")

        declared_points = {e["point"] for e in manifest.get("extensions", []) if isinstance(e, dict) and isinstance(e.get("point"), str)}
        for pt in declared_points:
            ep = points_map.get(pt)
            if ep is None:
                errs.append(f"extension point {pt!r} not formalized in extension-points.json")
                continue
            m_schema = ep.get("manifest_schema")
            if isinstance(m_schema, dict) and pt in manifest:
                m_errs = validate_instance(manifest[pt], m_schema, f"manifest.{pt}")
                errs.extend(m_errs)

        transcripts = bp.get("transcripts", [])
        if not isinstance(transcripts, list) or not transcripts:
            errs.append("blueprint must include at least 1 golden protocol transcript")

        referenced_by_repo: dict[str, set[str]] = {}
        referenced_by_repo_point: dict[tuple[str, str], set[str]] = {}
        mutation_methods_by_repo: dict[str, set[str]] = {}
        transcript_points_seen: set[str] = set()
        for t_idx, tr in enumerate(transcripts if isinstance(transcripts, list) else []):
            if not isinstance(tr, dict):
                errs.append(f"transcript[{t_idx}] must be object")
                continue
            t_repo = tr.get("archetype")
            t_point = tr.get("point")
            if t_repo not in materialized:
                errs.append(f"transcript[{t_idx}]: unknown archetype {t_repo!r}")
                continue
            if t_point not in declared_points:
                errs.append(f"transcript[{t_idx}]: point {t_point!r} not declared in plugin.toml")
                continue
            ep = points_map.get(t_point)
            if not ep:
                errs.append(f"transcript[{t_idx}]: point {t_point!r} not formalized")
                continue
            transcript_points_seen.add(t_point)
            methods_map = {m["name"]: m for m in ep.get("methods", []) if isinstance(m, dict) and isinstance(m.get("name"), str)}
            exchanges = tr.get("exchanges", [])
            if not isinstance(exchanges, list) or not exchanges:
                errs.append(f"transcript[{t_idx}]: empty exchanges")
                continue
            last_id = 0
            all_strings: set[str] = set()
            for ex_idx, ex in enumerate(exchanges):
                if not isinstance(ex, dict):
                    errs.append(f"transcript[{t_idx}].exchanges[{ex_idx}] must be object")
                    continue
                method = ex.get("method")
                req = ex.get("request")
                resp = ex.get("response")
                if method not in methods_map:
                    errs.append(f"transcript[{t_idx}].exchanges[{ex_idx}]: unknown method {method!r} for {t_point}")
                    continue
                if not isinstance(req, dict) or not isinstance(resp, dict):
                    errs.append(f"transcript[{t_idx}].exchanges[{ex_idx}]: request/response must be objects")
                    continue
                req_id = req.get("id")
                resp_id = resp.get("id")
                if not isinstance(req_id, int) or req_id <= last_id or resp_id != req_id:
                    errs.append(f"transcript[{t_idx}].exchanges[{ex_idx}]: request/response id must be strictly monotonic and matched")
                else:
                    last_id = req_id
                m_spec = methods_map[method]
                if isinstance(m_spec.get("request_schema"), dict):
                    errs.extend(validate_instance(req, m_spec["request_schema"], f"transcript[{t_idx}].{method}.req"))
                if isinstance(m_spec.get("response_schema"), dict):
                    errs.extend(validate_instance(resp, m_spec["response_schema"], f"transcript[{t_idx}].{method}.resp"))
                if m_spec.get("stages_mutation") is True:
                    mutation_methods_by_repo.setdefault(t_repo, set()).add(method)
                _collect_strings(req, all_strings)
                _collect_strings(resp, all_strings)
            spec, _ = materialized[t_repo]
            matched_files = {f for f in spec.files if any(f in s for s in all_strings)}
            if not matched_files:
                errs.append(f"transcript[{t_idx}]: must reference at least 1 real file from {t_repo}")
            referenced_by_repo.setdefault(t_repo, set()).update(matched_files)
            referenced_by_repo_point.setdefault((t_repo, t_point), set()).update(matched_files)
        missing_tr_pts = declared_points - transcript_points_seen
        if missing_tr_pts:
            errs.append(f"missing golden transcript for declared points: {sorted(missing_tr_pts)}")

        fp = (
            paradigm,
            tuple(sorted(declared_points)),
            tuple(sorted(archetypes)) if isinstance(archetypes, list) else (),
        )
        if fp in fingerprints and len(declared_points) == 1 and len(archetypes) == 1:
            errs.append("duplicate single-point single-archetype plugin blueprint")

        if errs:
            issues.append(f"plugin {sub.name}: " + "; ".join(errs[:6]))
            continue

        fingerprints.add(fp)
        validated.append(
            ValidatedPlugin(
                id=manifest["id"],
                manifest=manifest,
                blueprint=bp,
                points=declared_points,
                archetypes=set(archetypes),
                paradigm=paradigm,
                runtime=runtime,
                wrapping_tools=[str(t) for t in wrapping_tools],
                estimated_loc=est_loc,
                referenced_files_by_repo=referenced_by_repo,
                referenced_files_by_repo_point=referenced_by_repo_point,
                mutation_methods_by_repo=mutation_methods_by_repo,
            )
        )

    return validated, issues


def evaluate_trunk_strength(
    repo_root: Path,
    trunk_doc: dict[str, Any] | None,
    ext_points_doc: dict[str, Any] | None,
    compat_doc: dict[str, Any] | None,
    sec_doc: dict[str, Any] | None,
    validated_plugins: list[ValidatedPlugin],
    cargo_trunk_ok: bool,
) -> tuple[float, dict[str, Any]]:
    leaks: list[str] = []
    for name, doc in (
        ("trunk-primitives.json", trunk_doc),
        ("extension-points.json", ext_points_doc),
        ("compatibility-policy.json", compat_doc),
        ("security-rules.json", sec_doc),
    ):
        if doc is not None:
            leaks.extend(scan_trunk_leaks(doc, name))

    purity_score = 2.0 if cargo_trunk_ok else 0.0
    if trunk_doc is not None and ext_points_doc is not None:
        if not leaks:
            purity_score += 2.0
        else:
            purity_score += max(0.0, 2.0 - 0.5 * len(leaks))

    if not isinstance(trunk_doc, dict):
        return round(purity_score, 2), {
            "purity_score": round(purity_score, 2),
            "pillars_score": 0.0,
            "zero_config_score": 0.0,
            "discipline_score": 0.0,
            "trunk_leaks": len(leaks),
            "leak_details": leaks,
            "missing_pillars": list(REQUIRED_TRUNK_PILLARS),
            "bad_anchors": [],
        }

    primitives = trunk_doc.get("primitives", [])
    prim_by_id: dict[str, dict[str, Any]] = {}
    prim_by_pillar: dict[str, dict[str, Any]] = {}
    bad_anchors: list[str] = []
    for p in primitives if isinstance(primitives, list) else []:
        if not isinstance(p, dict) or not isinstance(p.get("id"), str):
            continue
        prim_by_id[p["id"]] = p
        if isinstance(p.get("pillar"), str):
            prim_by_pillar[p["pillar"]] = p
        for anchor in p.get("anchor_modules", []):
            if not isinstance(anchor, str) or not (repo_root / anchor).exists():
                bad_anchors.append(f"{p['id']}:{anchor}")

    point_to_prims: dict[str, set[str]] = {}
    prim_to_points: dict[str, set[str]] = {pid: set() for pid in prim_by_id}
    if isinstance(ext_points_doc, dict):
        for ep in ext_points_doc.get("extension_points", []):
            if not isinstance(ep, dict) or not isinstance(ep.get("id"), str):
                continue
            used = {x for x in ep.get("trunk_primitives_used", []) if x in prim_by_id}
            point_to_prims[ep["id"]] = used
            for pid in used:
                prim_to_points[pid].add(ep["id"])

    prim_to_archetypes: dict[str, set[str]] = {pid: set() for pid in prim_by_id}
    for vp in validated_plugins:
        for pt in vp.points:
            for pid in point_to_prims.get(pt, set()):
                prim_to_archetypes[pid].update(vp.archetypes)

    pillars_score = 0.0
    missing_pillars: list[str] = []
    zero_cfg_hits = 0
    for pillar in REQUIRED_TRUNK_PILLARS:
        p = prim_by_pillar.get(pillar)
        if not p:
            missing_pillars.append(pillar)
            continue
        pid = p["id"]
        anchors = p.get("anchor_modules", [])
        anchors_ok = bool(anchors) and all(isinstance(a, str) and (repo_root / a).exists() for a in anchors)
        invariants_ok = isinstance(p.get("invariants"), list) and len(p["invariants"]) >= 2
        zero_cfg_ok = isinstance(p.get("zero_config_behavior"), str) and len(p["zero_config_behavior"].strip()) >= 15
        if anchors_ok and invariants_ok and zero_cfg_ok:
            pillars_score += 0.40
            zero_cfg_hits += 1
        pts_used = len(prim_to_points.get(pid, set()))
        archs_used = len(prim_to_archetypes.get(pid, set()))
        pillars_score += 0.30 * min(1.0, pts_used / 2.0)
        pillars_score += 0.30 * min(1.0, archs_used / 3.0)

    ep_degrade_hits = 0
    ep_total = 0
    if isinstance(ext_points_doc, dict):
        for ep in ext_points_doc.get("extension_points", []):
            if not isinstance(ep, dict):
                continue
            ep_total += 1
            deg = ep.get("degradation_policy", {})
            if isinstance(deg, dict) and all(
                isinstance(deg.get(k), str) and len(deg[k].strip()) >= 8
                for k in ("when_absent", "when_crashed", "when_timed_out", "when_read_only")
            ):
                ep_degrade_hits += 1
    zero_cfg_global = isinstance(trunk_doc.get("zero_plugin_invariants"), list) and len(trunk_doc["zero_plugin_invariants"]) >= 3
    zero_config_score = (
        1.50 * (zero_cfg_hits / len(REQUIRED_TRUNK_PILLARS))
        + (1.50 * (ep_degrade_hits / ep_total) if ep_total else 0.0)
        + (1.00 if zero_cfg_global else 0.0)
    )

    tx_prim_ids = {p["id"] for p in prim_by_id.values() if p.get("pillar") == "atomic_tx_engine"}
    ui_prim_ids = {p["id"] for p in prim_by_id.values() if p.get("pillar") == "host_ui_surface_system"}
    sup_prim_ids = {p["id"] for p in prim_by_id.values() if p.get("pillar") == "plugin_runtime_supervisor"}
    sbx_prim_ids = {p["id"] for p in prim_by_id.values() if p.get("pillar") == "capability_sandbox_governance"}

    anti_bypass_ok = bool(ep_total)
    anti_bypass_fails: list[str] = []
    if isinstance(ext_points_doc, dict):
        for ep in ext_points_doc.get("extension_points", []):
            if not isinstance(ep, dict) or not isinstance(ep.get("id"), str):
                continue
            eid = ep["id"]
            used = point_to_prims.get(eid, set())
            if eid in ("workbench", "file_action", "importer"):
                if not (used & tx_prim_ids) or ep.get("direct_repo_write") is not False:
                    anti_bypass_ok = False
                    anti_bypass_fails.append(f"{eid}: must bind atomic_tx_engine and set direct_repo_write=false")
            if eid in ("workbench", "panel", "previewer"):
                if not (used & ui_prim_ids) or ep.get("raw_html_allowed") is not False:
                    anti_bypass_ok = False
                    anti_bypass_fails.append(f"{eid}: must bind host_ui_surface_system and set raw_html_allowed=false")
            if ep.get("lifecycle") != "declarative":
                if not (used & sup_prim_ids) or not (used & sbx_prim_ids):
                    anti_bypass_ok = False
                    anti_bypass_fails.append(f"{eid}: executable point must bind supervisor and sandbox")

    shared_ratio = (
        sum(1 for pid in prim_by_id if len(prim_to_points.get(pid, set())) >= 2) / len(prim_by_id)
        if prim_by_id
        else 0.0
    )
    discipline_score = (2.0 if anti_bypass_ok else 0.0) + 2.0 * shared_ratio

    total = round(min(20.0, purity_score + pillars_score + zero_config_score + discipline_score), 2)
    return total, {
        "purity_score": round(purity_score, 2),
        "pillars_score": round(pillars_score, 2),
        "zero_config_score": round(zero_config_score, 2),
        "discipline_score": round(discipline_score, 2),
        "trunk_leaks": len(leaks),
        "leak_details": leaks,
        "missing_pillars": missing_pillars,
        "bad_anchors": bad_anchors,
        "anti_bypass_fails": anti_bypass_fails,
        "shared_primitive_ratio": round(shared_ratio, 3),
    }


def _simulate_negotiation(compat_doc: dict[str, Any]) -> tuple[int, int, list[str]]:
    rules = compat_doc.get("version_negotiation", {})
    if not isinstance(rules, dict):
        return 0, 5, ["missing version_negotiation"]
    passed = 0
    fails: list[str] = []

    if rules.get("v1_plugin_on_v2_host") == "allow_via_compat_adapter":
        passed += 1
    else:
        fails.append("v1_plugin_on_v2_host must be allow_via_compat_adapter")

    if rules.get("v2_optional_cap_on_v1_host") == "negotiate_down_gracefully":
        passed += 1
    else:
        fails.append("v2_optional_cap_on_v1_host must be negotiate_down_gracefully")

    if rules.get("v2_required_cap_on_v1_host") == "reject_with_upgrade_guidance":
        passed += 1
    else:
        fails.append("v2_required_cap_on_v1_host must be reject_with_upgrade_guidance")

    if rules.get("unknown_optional_capability") == "ignore_with_warning":
        passed += 1
    else:
        fails.append("unknown_optional_capability must be ignore_with_warning")

    if rules.get("unknown_required_capability") == "reject_cleanly":
        passed += 1
    else:
        fails.append("unknown_required_capability must be reject_cleanly")

    return passed, 5, fails


def evaluate_iec_architecture(
    repo_root: Path,
    ext_points_doc: dict[str, Any] | None,
    compat_doc: dict[str, Any] | None,
    pipelines_doc: dict[str, Any] | None,
    validated_plugins: list[ValidatedPlugin],
    builtin_pack_compat_ok: bool,
    materialized: dict[str, tuple[RepoFixtureSpec, Path]],
) -> tuple[float, dict[str, Any]]:
    decisions_toml = repo_root / "runners" / "decisions" / "plugin.toml"
    legacy_manifest_ok = False
    if decisions_toml.is_file():
        try:
            dm = tomllib.loads(decisions_toml.read_text(encoding="utf-8"))
            known_pts = set(EXISTING_MANIFEST_POINTS) | (
                {e["id"] for e in ext_points_doc.get("extension_points", []) if isinstance(e, dict) and isinstance(e.get("id"), str)}
                if isinstance(ext_points_doc, dict)
                else set()
            )
            known_perms = set(ext_points_doc.get("permission_kinds", ["read", "network", "cost", "exec", "gpu", "stage_write"])) if isinstance(ext_points_doc, dict) else {"read", "network", "cost"}
            legacy_manifest_ok = len(_validate_manifest_dict(dm, known_pts, known_perms)) == 0
        except Exception:
            legacy_manifest_ok = False

    compat_back = (1.0 if builtin_pack_compat_ok else 0.0) + (1.0 if legacy_manifest_ok else 0.0)
    if isinstance(compat_doc, dict):
        bc = compat_doc.get("backward_compatibility", {})
        if (
            isinstance(bc, dict)
            and bc.get("preserve_tools_toml_local_registration") is True
            and bc.get("preserve_judge_v1_cli_protocol") is True
            and bc.get("preserve_repograph_toml_v1_schema") is True
            and bc.get("preserve_catalog_json_format") is True
        ):
            compat_back += 1.0

    interface_score = 0.0
    extension_score = 0.0
    compat_forward = 0.0
    compat_platform = 0.0
    formalized_points: list[str] = []
    schema_issues: list[str] = []

    if isinstance(ext_points_doc, dict):
        eps = [e for e in ext_points_doc.get("extension_points", []) if isinstance(e, dict) and isinstance(e.get("id"), str)]
        valid_schema_eps = 0
        valid_error_eps = 0
        valid_surface_eps = 0
        valid_target_eps: set[str] = set()

        for ep in eps:
            eid = ep["id"]
            ms_ok, ms_errs = is_valid_schema_object(ep.get("manifest_schema"))
            hs_ok, hs_errs = is_valid_schema_object(ep.get("handshake_schema"))
            methods = ep.get("methods", [])
            methods_ok = isinstance(methods, list) and len(methods) >= 1
            for m in methods if isinstance(methods, list) else []:
                if not isinstance(m, dict) or not isinstance(m.get("name"), str):
                    methods_ok = False
                    continue
                rq_ok, _ = is_valid_schema_object(m.get("request_schema"))
                rs_ok, _ = is_valid_schema_object(m.get("response_schema"))
                if not (rq_ok and rs_ok):
                    methods_ok = False
                    schema_issues.append(f"{eid}.{m['name']}: invalid request/response schema")
            if ms_ok and hs_ok and methods_ok:
                valid_schema_eps += 1
                formalized_points.append(eid)
                if eid in TARGET_EXTENSION_POINTS:
                    valid_target_eps.add(eid)
            else:
                schema_issues.extend(f"{eid}.manifest: {x}" for x in ms_errs)
                schema_issues.extend(f"{eid}.handshake: {x}" for x in hs_errs)

            err_codes = ep.get("error_codes", [])
            err_ok = (
                isinstance(err_codes, list)
                and len(err_codes) >= 3
                and all(
                    isinstance(c, dict)
                    and isinstance(c.get("code"), str)
                    and isinstance(c.get("http_status"), int)
                    and isinstance(c.get("recoverable"), bool)
                    and isinstance(c.get("user_action"), str)
                    for c in err_codes
                )
                and isinstance(ep.get("max_payload_bytes"), int)
                and ep["max_payload_bytes"] > 0
                and isinstance(ep.get("timeout_policy"), dict)
            )
            if err_ok:
                valid_error_eps += 1

            http_eps = ep.get("http_endpoints", [])
            cli_cmds = ep.get("cli_commands", [])
            surf_ok = (
                isinstance(http_eps, list)
                and len(http_eps) >= 1
                and all(isinstance(h, str) and "/api/" in h for h in http_eps)
                and isinstance(cli_cmds, list)
                and len(cli_cmds) >= 1
                and all(isinstance(c, str) and c.startswith("repograph ") for c in cli_cmds)
            )
            if surf_ok:
                valid_surface_eps += 1

        denom = max(len(TARGET_EXTENSION_POINTS), len(eps))
        if eps:
            interface_score += 3.0 * min(1.0, valid_schema_eps / denom)
            interface_score += 2.0 * min(1.0, valid_error_eps / denom)
            interface_score += 2.0 * min(1.0, valid_surface_eps / denom)

        existing_preserved = all(p in valid_target_eps for p in EXISTING_MANIFEST_POINTS)
        if existing_preserved:
            extension_score += 3.5 * min(1.0, len(valid_target_eps) / len(TARGET_EXTENSION_POINTS))
        else:
            extension_score += 1.5 * (len(valid_target_eps & set(EXISTING_MANIFEST_POINTS)) / len(EXISTING_MANIFEST_POINTS))

    if isinstance(compat_doc, dict):
        tiers = compat_doc.get("three_tier_boundary", {})
        if isinstance(tiers, dict) and all(
            isinstance(tiers.get(k), dict)
            and isinstance(tiers[k].get("owns"), list)
            and len(tiers[k]["owns"]) >= 3
            and isinstance(tiers[k].get("forbids"), list)
            and len(tiers[k]["forbids"]) >= 2
            for k in ("trunk", "pack", "plugin")
        ):
            interface_score += 2.0

        neg_ok, neg_total, _ = _simulate_negotiation(compat_doc)
        compat_forward = 2.5 * (neg_ok / neg_total)

        plat_matrix = compat_doc.get("platform_matrix", {})
        if isinstance(plat_matrix, dict):
            plat_hits = sum(
                1
                for k in REQUIRED_PLATFORMS
                if isinstance(plat_matrix.get(k), dict)
                and isinstance(plat_matrix[k].get("isolation"), str)
                and isinstance(plat_matrix[k].get("fallback"), str)
            )
            compat_platform += 1.0 * (plat_hits / len(REQUIRED_PLATFORMS))

        runtimes = {vp.runtime for vp in validated_plugins}
        compat_platform += 0.75 * min(1.0, len(runtimes) / 4.0)

        standards = compat_doc.get("ecosystem_bridges", [])
        vp_ids = {vp.id for vp in validated_plugins}
        valid_std = {
            s["standard"]
            for s in (standards if isinstance(standards, list) else [])
            if isinstance(s, dict)
            and isinstance(s.get("standard"), str)
            and isinstance(s.get("plugin_ids"), list)
            and any(pid in vp_ids for pid in s["plugin_ids"])
        }
        compat_platform += 0.75 * min(1.0, len(valid_std) / 5.0)

    multi_point_plugins = [vp for vp in validated_plugins if len(vp.points) >= 2]
    extension_score += 2.0 * min(1.0, len(multi_point_plugins) / 3.0)

    valid_pipelines = 0
    pipeline_archetypes: set[str] = set()
    vp_map = {vp.id: vp for vp in validated_plugins}
    if isinstance(pipelines_doc, dict):
        for pipe in pipelines_doc.get("pipelines", []):
            if not isinstance(pipe, dict):
                continue
            if pipe.get("direct_plugin_coupling") is not False:
                continue
            arch = pipe.get("archetype")
            if arch not in materialized:
                continue
            stages = pipe.get("stages", [])
            if not isinstance(stages, list) or len(stages) < 2:
                continue
            ok = True
            distinct_plugins: set[str] = set()
            for st in stages:
                if not isinstance(st, dict):
                    ok = False
                    break
                pid = st.get("plugin_id")
                pt = st.get("point")
                handoff = st.get("trunk_handoff_primitive")
                if pid not in vp_map or pt not in vp_map[pid].points or not isinstance(handoff, str) or not handoff:
                    ok = False
                    break
                distinct_plugins.add(pid)
            if ok and len(distinct_plugins) >= 2:
                valid_pipelines += 1
                pipeline_archetypes.add(arch)
    extension_score += 2.5 * min(1.0, min(valid_pipelines, len(pipeline_archetypes)) / 4.0)

    compat_score = compat_back + compat_forward + compat_platform
    total = round(min(25.0, interface_score + extension_score + compat_score), 2)
    return total, {
        "interface_score": round(interface_score, 2),
        "extension_score": round(extension_score, 2),
        "compatibility_score": round(compat_score, 2),
        "formalized_points": sorted(formalized_points),
        "multi_point_plugins": len(multi_point_plugins),
        "valid_pipelines": valid_pipelines,
        "legacy_manifest_ok": legacy_manifest_ok,
        "schema_issues": schema_issues[:8],
    }


def evaluate_ecosystem_and_repo_workflows(
    materialized: dict[str, tuple[RepoFixtureSpec, Path]],
    pack_results: dict[str, Any],
    validated_plugins: list[ValidatedPlugin],
) -> tuple[float, float, int, dict[str, Any]]:
    repo_total = 0.0
    archetypes_fully_covered = 0
    per_repo_detail: dict[str, dict[str, Any]] = {}

    for repo_id, (spec, _) in materialized.items():
        p_res = pack_results[repo_id]
        pack_pts = p_res.score
        repo_plugins = [vp for vp in validated_plugins if repo_id in vp.archetypes]

        has_extract_preview = any(
            bool((vp.referenced_files_by_repo_point.get((repo_id, "extractor"), set()) | vp.referenced_files_by_repo_point.get((repo_id, "previewer"), set())) & set(spec.signature_files))
            for vp in repo_plugins
        )
        has_stage_panel = any(
            bool(vp.referenced_files_by_repo_point.get((repo_id, "workbench"), set()) | vp.referenced_files_by_repo_point.get((repo_id, "panel"), set()))
            for vp in repo_plugins
        )
        has_safe_mut = any(
            bool(vp.referenced_files_by_repo_point.get((repo_id, "file_action"), set()) | vp.referenced_files_by_repo_point.get((repo_id, "importer"), set()) | vp.referenced_files_by_repo_point.get((repo_id, "workbench"), set()))
            and bool(vp.mutation_methods_by_repo.get(repo_id))
            and vp.blueprint.get("routes_mutations_through_tx_engine") is True
            for vp in repo_plugins
        )
        has_check_judge = any(
            bool(vp.referenced_files_by_repo_point.get((repo_id, "check"), set()) | vp.referenced_files_by_repo_point.get((repo_id, "judge"), set()))
            for vp in repo_plugins
        )
        w_score = (
            pack_pts
            + (0.40 if has_extract_preview else 0.0)
            + (0.40 if has_stage_panel else 0.0)
            + (0.40 if has_safe_mut else 0.0)
            + (0.40 if has_check_judge else 0.0)
        )
        repo_total += w_score
        if pack_pts >= 0.30 and has_extract_preview and has_stage_panel and has_safe_mut and has_check_judge:
            archetypes_fully_covered += 1
        per_repo_detail[repo_id] = {
            "score": round(w_score, 2),
            "pack": round(pack_pts, 2),
            "extract_preview": has_extract_preview,
            "stage_panel": has_stage_panel,
            "safe_mut": has_safe_mut,
            "check_judge": has_check_judge,
            "pack_notes": p_res.details[:4],
        }

    unique_archetypes = {a for vp in validated_plugins for a in vp.archetypes if a in materialized}
    unique_points = {pt for vp in validated_plugins for pt in vp.points}
    unique_paradigms = {vp.paradigm for vp in validated_plugins if vp.paradigm in REQUIRED_PARADIGMS}
    cross_arch_plugins = [vp for vp in validated_plugins if len(vp.archetypes) >= 2]
    thin_wrappers = [vp for vp in validated_plugins if len(vp.wrapping_tools) >= 1 and vp.estimated_loc <= 500]

    eco_score = (
        3.0 * (len(unique_archetypes) / len(materialized))
        + 3.0 * min(1.0, len(unique_points) / len(TARGET_EXTENSION_POINTS))
        + 3.0 * (len(unique_paradigms) / len(REQUIRED_PARADIGMS))
        + 1.5 * min(1.0, len(cross_arch_plugins) / 5.0)
        + 1.5 * min(1.0, len(thin_wrappers) / 6.0)
    )
    return round(min(20.0, repo_total), 2), round(min(12.0, eco_score), 2), archetypes_fully_covered, {
        "per_repo": per_repo_detail,
        "unique_archetypes": len(unique_archetypes),
        "unique_points": len(unique_points),
        "unique_paradigms": sorted(unique_paradigms),
        "cross_arch_plugins": len(cross_arch_plugins),
        "thin_wrappers": len(thin_wrappers),
    }


def check_zero_comments(repo_root: Path) -> tuple[bool, list[str]]:
    violations: list[str] = []

    def check_code_lines(rel_label: str, lines: list[str], lang: str) -> None:
        for idx, raw in enumerate(lines, 1):
            s = raw.strip()
            if not s:
                continue
            if idx == 1 and lang in ("sh", "py", "js", "mjs") and s.startswith("#!"):
                continue
            if lang in ("py", "sh", "toml", "yaml", "yml"):
                if s.startswith("#"):
                    violations.append(f"{rel_label}:{idx}: hash comment")
            elif lang in ("rs", "ts", "tsx", "js", "mjs", "json", "css"):
                if s.startswith("//") or s.startswith("/*") or s.startswith("<!--"):
                    violations.append(f"{rel_label}:{idx}: slash/block comment")

    auto_sh = repo_root / "autoresearch.sh"
    if auto_sh.is_file():
        check_code_lines("autoresearch.sh", auto_sh.read_text(encoding="utf-8").splitlines(), "sh")

    for base in (repo_root / "bench", repo_root / "docs"):
        if not base.is_dir():
            continue
        for file in sorted(base.rglob("*")):
            if not file.is_file() or "__pycache__" in file.parts:
                continue
            rel = str(file.relative_to(repo_root))
            ext = file.suffix.lstrip(".").lower()
            if ext in ("py", "sh", "toml", "yaml", "yml", "rs", "ts", "tsx", "js", "mjs", "json", "css"):
                check_code_lines(rel, file.read_text(encoding="utf-8").splitlines(), ext)
            elif ext == "md":
                in_fence = False
                fence_lang = ""
                fence_lines: list[tuple[int, str]] = []
                for idx, line in enumerate(file.read_text(encoding="utf-8").splitlines(), 1):
                    st = line.strip()
                    if st.startswith("```"):
                        if not in_fence:
                            in_fence = True
                            fence_lang = st[3:].strip().lower().split()[0] if st[3:].strip() else ""
                            fence_lines = []
                        else:
                            if fence_lang in ("py", "python", "sh", "bash", "toml", "yaml", "yml", "rs", "rust", "ts", "tsx", "js", "mjs", "json", "css"):
                                norm_lang = {"python": "py", "bash": "sh", "rust": "rs"}.get(fence_lang, fence_lang)
                                for ln_no, fl in fence_lines:
                                    s = fl.strip()
                                    if not s:
                                        continue
                                    if norm_lang in ("py", "sh", "toml", "yaml", "yml") and s.startswith("#"):
                                        violations.append(f"{rel}:{ln_no}: comment in {fence_lang} fence")
                                    elif norm_lang in ("rs", "ts", "tsx", "js", "mjs", "json", "css") and (s.startswith("//") or s.startswith("/*")):
                                        violations.append(f"{rel}:{ln_no}: comment in {fence_lang} fence")
                            in_fence = False
                            fence_lang = ""
                    elif in_fence:
                        fence_lines.append((idx, line))

    return len(violations) == 0, violations


def evaluate_plan_grounding(
    repo_root: Path,
    trunk_doc: dict[str, Any] | None,
    ext_points_doc: dict[str, Any] | None,
    roadmap_doc: dict[str, Any] | None,
    pipelines_doc: dict[str, Any] | None,
    validated_plugins: list[ValidatedPlugin],
    materialized: dict[str, tuple[RepoFixtureSpec, Path]],
    zero_comments_ok: bool,
) -> tuple[float, dict[str, Any]]:
    docs_dir = repo_root / "docs"
    md_files = sorted(docs_dir.rglob("*.md")) if docs_dir.is_dir() else []
    combined_md = "\n".join(f.read_text(encoding="utf-8") for f in md_files)

    broken_links: list[str] = []
    valid_links = 0
    for f in md_files:
        text = f.read_text(encoding="utf-8")
        for m in re.finditer(r"\]\((file://[^)\s]+)\)", text):
            raw = unquote(m.group(1)[len("file://"):]).split("#", 1)[0]
            if Path(raw).exists():
                valid_links += 1
            else:
                broken_links.append(f"{f.relative_to(repo_root)} -> {raw}")
        for m in re.finditer(r"\]\((?!https?://|file://|mailto:|#)([^)\s]+)\)", text):
            rel_target = m.group(1).split("#", 1)[0]
            if not rel_target:
                continue
            if (f.parent / rel_target).exists() or (repo_root / rel_target).exists():
                valid_links += 1
            else:
                broken_links.append(f"{f.relative_to(repo_root)} -> {rel_target}")
        for m in re.finditer(r"`(docs/[A-Za-z0-9_./-]+\.[A-Za-z0-9_]+)`", text):
            rel = m.group(1)
            if (repo_root / rel).exists():
                valid_links += 1
            else:
                broken_links.append(f"{f.relative_to(repo_root)} -> {rel}")
    if valid_links == 0:
        anchor_score = 0.0
    else:
        ratio = valid_links / (valid_links + len(broken_links))
        breadth = min(1.0, valid_links / 15.0)
        anchor_score = 2.5 * ratio * (0.5 + 0.5 * breadth)

    consistency_hits = 0
    consistency_total = 0
    missing_in_docs: list[str] = []
    if isinstance(trunk_doc, dict):
        for p in trunk_doc.get("primitives", []):
            if isinstance(p, dict) and isinstance(p.get("id"), str):
                consistency_total += 1
                if p["id"] in combined_md:
                    consistency_hits += 1
                else:
                    missing_in_docs.append(f"primitive:{p['id']}")
    if isinstance(ext_points_doc, dict):
        for ep in ext_points_doc.get("extension_points", []):
            if isinstance(ep, dict) and isinstance(ep.get("id"), str):
                consistency_total += 1
                if ep["id"] in combined_md:
                    consistency_hits += 1
                else:
                    missing_in_docs.append(f"point:{ep['id']}")
    for repo_id in materialized:
        consistency_total += 1
        if repo_id in combined_md:
            consistency_hits += 1
        else:
            missing_in_docs.append(f"archetype:{repo_id}")
    for vp in validated_plugins:
        consistency_total += 1
        if vp.id in combined_md:
            consistency_hits += 1
        else:
            missing_in_docs.append(f"plugin:{vp.id}")
    if isinstance(pipelines_doc, dict):
        for pipe in pipelines_doc.get("pipelines", []):
            if isinstance(pipe, dict) and isinstance(pipe.get("id"), str):
                consistency_total += 1
                if pipe["id"] in combined_md:
                    consistency_hits += 1
                else:
                    missing_in_docs.append(f"pipeline:{pipe['id']}")

    has_spec_files = trunk_doc is not None and ext_points_doc is not None
    consistency_score = (2.5 * (consistency_hits / consistency_total)) if (has_spec_files and consistency_total > 0) else 0.0
    roadmap_score = 0.0
    if isinstance(roadmap_doc, dict):
        phases = roadmap_doc.get("phases", [])
        valid_phases = 0
        for ph in phases if isinstance(phases, list) else []:
            if not isinstance(ph, dict):
                continue
            mods = ph.get("target_modules", [])
            gates = ph.get("acceptance_gates", [])
            if (
                isinstance(ph.get("id"), str)
                and isinstance(mods, list)
                and mods
                and all(isinstance(x, str) and (repo_root / x).exists() for x in mods)
                and isinstance(gates, list)
                and len(gates) >= 2
            ):
                valid_phases += 1
        non_goals = roadmap_doc.get("non_goals", [])
        decisions = roadmap_doc.get("decisions", [])
        migration = roadmap_doc.get("migration_steps", [])
        roadmap_score += 0.8 * min(1.0, valid_phases / 3.0)
        roadmap_score += 0.4 if (isinstance(non_goals, list) and len(non_goals) >= 4) else 0.0
        roadmap_score += 0.4 if (isinstance(decisions, list) and len(decisions) >= 4) else 0.0
        roadmap_score += 0.4 if (isinstance(migration, list) and len(migration) >= 3) else 0.0

    hygiene_score = 1.0 if zero_comments_ok else 0.0
    total = round(min(8.0, anchor_score + consistency_score + roadmap_score + hygiene_score), 2)
    return total, {
        "anchor_score": round(anchor_score, 2),
        "consistency_score": round(consistency_score, 2),
        "roadmap_score": round(roadmap_score, 2),
        "hygiene_score": round(hygiene_score, 2),
        "valid_links": valid_links,
        "broken_links": broken_links[:8],
        "missing_in_docs": missing_in_docs[:10],
    }
