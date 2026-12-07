import json
import subprocess
import tempfile
from pathlib import Path
from typing import Any

from .spec_validator import scan_trunk_leaks

REQUIRED_TS_EXPORTS = (
    "ExtensionPointId",
    "PermissionKindV2",
    "VirtualFileSource",
    "FileFacetsResponse",
    "TxOperation",
    "TxPlan",
    "TxBatchReceipt",
    "TxUndoReceipt",
    "WorkbenchNavItem",
    "WorkbenchOpenResponse",
    "WorkbenchOverrideResponse",
    "PreviewRenderResponse",
    "PanelInspectResponse",
    "FileActionPlanResponse",
    "ImportStageResponse",
    "CheckFinding",
    "PluginVerifyReport",
    "ExtensionsSummary",
)


def _has_cycle(graph: dict[str, list[str]]) -> list[str]:
    state: dict[str, int] = {}
    cycles: list[str] = []

    def dfs(node: str, trail: list[str]) -> None:
        state[node] = 1
        for nxt in graph.get(node, []):
            if nxt not in graph:
                continue
            if state.get(nxt, 0) == 1:
                cycles.append(" -> ".join(trail + [nxt]))
            elif state.get(nxt, 0) == 0:
                dfs(nxt, trail + [nxt])
        state[node] = 2

    for n in sorted(graph):
        if state.get(n, 0) == 0:
            dfs(n, [n])
    return cycles


def evaluate_contracts_and_crates(
    repo_root: Path,
    crate_doc: dict[str, Any] | None,
    ext_points_doc: dict[str, Any] | None,
) -> tuple[float, dict[str, Any]]:
    ts_file = repo_root / "docs" / "architecture" / "contracts" / "extensions-v2.ts"
    tsc_bin = repo_root / "web" / "node_modules" / ".bin" / "tsc"

    tsc_ok = False
    ts_leaks: list[str] = []
    missing_exports: list[str] = []
    tsc_err = ""
    ts_score = 0.0

    if ts_file.is_file() and tsc_bin.is_file():
        ts_text = ts_file.read_text(encoding="utf-8")
        ts_leaks = scan_trunk_leaks({"ts": ts_text}, "extensions-v2.ts")
        imports_base = "contract/api" in ts_text
        for exp in REQUIRED_TS_EXPORTS:
            if f"export interface {exp}" not in ts_text and f"export type {exp}" not in ts_text:
                missing_exports.append(exp)
        with tempfile.TemporaryDirectory(prefix="repograph-tsc-") as tmp:
            tsconfig = Path(tmp) / "tsconfig.json"
            tsconfig.write_text(
                json.dumps({
                    "compilerOptions": {
                        "target": "ES2022",
                        "module": "ESNext",
                        "moduleResolution": "bundler",
                        "strict": True,
                        "noEmit": True,
                        "skipLibCheck": True,
                    },
                    "files": [
                        str(repo_root / "contract" / "api.ts"),
                        str(ts_file),
                    ],
                }),
                encoding="utf-8",
            )
            proc = subprocess.run(
                [str(tsc_bin), "-p", str(tsconfig)],
                cwd=repo_root,
                capture_output=True,
                text=True,
                timeout=30,
            )
            tsc_ok = proc.returncode == 0
            if not tsc_ok:
                tsc_err = (proc.stdout + proc.stderr).strip()[:400]

        if tsc_ok:
            ts_score += 3.0
        if imports_base and not ts_leaks:
            ts_score += 1.5
        ts_score += 1.5 * ((len(REQUIRED_TS_EXPORTS) - len(missing_exports)) / len(REQUIRED_TS_EXPORTS))

    crate_score = 0.0
    cycles: list[str] = []
    bad_anchors: list[str] = []
    core_pure = False
    wire_score = 0.0
    exit_codes_ok = False

    if isinstance(crate_doc, dict):
        crate_leaks = scan_trunk_leaks(crate_doc, "crate-architecture.json")
        modules = crate_doc.get("modules", [])
        graph: dict[str, list[str]] = {}
        core_nodes: list[dict[str, Any]] = []
        for mod in modules if isinstance(modules, list) else []:
            if not isinstance(mod, dict) or not isinstance(mod.get("id"), str):
                continue
            mid = mod["id"]
            deps = [d for d in mod.get("depends_on", []) if isinstance(d, str)]
            graph[mid] = deps
            anchor = mod.get("anchor_path", "")
            if not isinstance(anchor, str) or not (repo_root / anchor).exists():
                bad_anchors.append(f"{mid}:{anchor}")
            if mod.get("crate") == "repograph-core":
                core_nodes.append(mod)

        cycles = _has_cycle(graph)
        crate_of = {m["id"]: m.get("crate") for m in modules if isinstance(m, dict) and isinstance(m.get("id"), str)}
        core_pure = bool(core_nodes) and all(
            all(crate_of.get(dep) == "repograph-core" for dep in m.get("depends_on", []) if dep in crate_of)
            and not any(bad in str(m.get("external_deps", [])).lower() for bad in ("axum", "hyper", "react", "electron"))
            for m in core_nodes
        )

        if len(graph) >= 12 and not cycles and not bad_anchors and not crate_leaks:
            crate_score += 2.5
        if core_pure:
            crate_score += 1.5

        exit_codes = crate_doc.get("cli_exit_codes", {})
        exit_codes_ok = (
            isinstance(exit_codes, dict)
            and all(str(code) in exit_codes for code in (0, 2, 3, 4, 5, 6))
        )
        wire_map = crate_doc.get("http_wire_contracts", [])
        declared_http = set()
        if isinstance(ext_points_doc, dict):
            for ep in ext_points_doc.get("extension_points", []):
                if isinstance(ep, dict):
                    declared_http.update(ep.get("http_endpoints", []))
        covered_http = {
            w.get("endpoint")
            for w in (wire_map if isinstance(wire_map, list) else [])
            if isinstance(w, dict)
            and isinstance(w.get("endpoint"), str)
            and isinstance(w.get("response_type"), str)
            and isinstance(w.get("read_only_behavior"), str)
        }
        http_ratio = len(declared_http & covered_http) / len(declared_http) if declared_http else 0.0
        wire_score = (2.5 * http_ratio) + (1.5 if exit_codes_ok else 0.0)

    total = round(min(14.0, ts_score + crate_score + wire_score), 2)
    return total, {
        "score": total,
        "tsc_ok": tsc_ok,
        "tsc_err": tsc_err,
        "ts_leaks": ts_leaks,
        "missing_exports": missing_exports,
        "crate_cycles": cycles,
        "bad_anchors": bad_anchors,
        "core_pure": core_pure,
        "exit_codes_ok": exit_codes_ok,
    }
