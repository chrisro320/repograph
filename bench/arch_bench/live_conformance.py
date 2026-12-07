import hashlib
import json
import subprocess
import tempfile
from pathlib import Path
from typing import Any

from .schema_check import validate_instance
from .tx_sim import SimulatedTxEngine


def _spawn_and_exchange(cmd: list[str], cwd: Path, requests: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], int, str]:
    proc = subprocess.Popen(
        cmd,
        cwd=cwd,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    assert proc.stdin is not None and proc.stdout is not None and proc.stderr is not None
    responses: list[dict[str, Any]] = []
    try:
        for req in requests:
            if isinstance(req, dict) and "__raw__" in req:
                proc.stdin.write(req["__raw__"] + "\n")
            else:
                proc.stdin.write(json.dumps(req) + "\n")
            proc.stdin.flush()
            line = proc.stdout.readline()
            if not line:
                break
            responses.append(json.loads(line))
        proc.stdin.close()
        rc = proc.wait(timeout=5)
        stderr = proc.stderr.read()
        return responses, rc, stderr
    except Exception as exc:
        proc.kill()
        proc.wait(timeout=2)
        return responses, -1, str(exc)


def run_live_conformance_suite(
    repo_root: Path,
    ext_points_doc: dict[str, Any] | None,
    tx_spec: dict[str, Any] | None,
) -> tuple[float, dict[str, Any]]:
    ref_dir = repo_root / "docs" / "architecture" / "reference-plugins"
    py_plugin = ref_dir / "ref-inspector-py" / "worker.py"
    node_plugin = ref_dir / "ref-action-node" / "worker.mjs"

    if not py_plugin.is_file() or not node_plugin.is_file() or not isinstance(ext_points_doc, dict):
        return 0.0, {
            "score": 0.0,
            "passed": 0,
            "total": 6,
            "failed": ["missing live reference plugins (ref-inspector-py/worker.py and ref-action-node/worker.mjs)"],
        }

    ep_map = {
        e["id"]: {m["name"]: m for m in e.get("methods", []) if isinstance(m, dict) and isinstance(m.get("name"), str)}
        for e in ext_points_doc.get("extension_points", [])
        if isinstance(e, dict) and isinstance(e.get("id"), str)
    }

    checks: list[tuple[str, bool, str]] = []

    with tempfile.TemporaryDirectory(prefix="repograph-live-conf-") as tmp:
        root = Path(tmp)
        repo_dir = root / "repo"
        stage_dir = root / "stage"
        state_dir = root / "state"
        blob_dir = root / "git_blobs"
        for d in (repo_dir, stage_dir, state_dir, blob_dir):
            d.mkdir(parents=True, exist_ok=True)

        csv_rel = "data/strings.csv"
        csv_file = repo_dir / csv_rel
        csv_file.parent.mkdir(parents=True, exist_ok=True)
        csv_file.write_text("key,en,zh-TW\nbtn_ok,OK,確定\nbtn_quit,Quit,\n", encoding="utf-8")
        csv_sha = hashlib.sha256(csv_file.read_bytes()).hexdigest()

        blob_v1 = blob_dir / "strings_head_prev.csv"
        blob_v1.write_text("key,en,zh-TW\nbtn_ok,OK,確定\n", encoding="utf-8")

        py_reqs = [
            {"id": 1, "method": "handshake", "params": {"host_api_version": 1, "required_capabilities": [], "optional_capabilities": ["unknown_future_cap"]}},
            {"id": 2, "method": "handshake", "params": {"host_api_version": 1, "required_capabilities": ["unknown_mandatory_cap"], "optional_capabilities": []}},
            {"id": 3, "method": "extract_batch", "params": {"files": [{"path": csv_rel, "sha256": csv_sha}]}},
            {"id": 4, "method": "run_checks", "params": {"scope_paths": [csv_rel]}},
            {"id": 5, "method": "extract_batch", "params": {"files": [{"path": "../etc/passwd", "sha256": "deadbeef"}]}},
            {"id": 6, "method": "extract_batch", "params": {"source": {"kind": "git_blob", "rev": "HEAD~1", "snapshot_path": str(blob_v1)}, "files": [{"path": csv_rel, "sha256": hashlib.sha256(blob_v1.read_bytes()).hexdigest()}]}},
            {"__raw__": "{not_valid_json"},
        ]
        py_resps, py_rc, py_err = _spawn_and_exchange(["python3", "-B", str(py_plugin), str(repo_dir)], repo_dir, py_reqs)

        ok_hs = (
            len(py_resps) >= 2
            and py_resps[0].get("ok") is True
            and py_resps[0].get("id") == 1
            and "unknown_future_cap" in py_resps[0].get("result", {}).get("ignored_optional_capabilities", [])
            and py_resps[1].get("ok") is False
            and py_resps[1].get("id") == 2
            and py_resps[1].get("error", {}).get("code") == "unsupported_capability"
        )
        checks.append(("live_01_python_handshake_negotiation", ok_hs, "ok" if ok_hs else f"py handshake failed: {py_resps[:2]} {py_err}"))

        ext_schema = ep_map.get("extractor", {}).get("extract_batch", {}).get("response_schema", {})
        chk_schema = ep_map.get("check", {}).get("run_checks", {}).get("response_schema", {})
        ok_ec = False
        if len(py_resps) >= 4:
            e_errs = validate_instance(py_resps[2], ext_schema, "live_extract")
            c_errs = validate_instance(py_resps[3], chk_schema, "live_check")
            findings = py_resps[3].get("result", {}).get("findings", [])
            ok_ec = not e_errs and not c_errs and len(findings) >= 1 and findings[0].get("path") == csv_rel
        checks.append(("live_02_python_extract_and_check_schema", ok_ec, "ok" if ok_ec else f"py extract/check failed: {py_resps[2:4]}"))

        ok_fuzz = (
            len(py_resps) >= 7
            and py_resps[4].get("ok") is False
            and py_resps[4].get("error", {}).get("code") == "invalid_path"
            and py_resps[6].get("ok") is False
            and py_resps[6].get("error", {}).get("code") == "malformed_json"
        )
        checks.append(("live_03_python_adversarial_traversal_and_malformed_json", ok_fuzz, "ok" if ok_fuzz else f"py fuzz failed: {py_resps[4:7]}"))

        ok_blob = (
            len(py_resps) >= 6
            and py_resps[5].get("ok") is True
            and py_resps[5].get("result", {}).get("items", [{}])[0].get("facets", {}).get("row_count") == 1
        )
        checks.append(("live_04_python_git_blob_virtual_snapshot", ok_blob, "ok" if ok_blob else f"py git_blob failed: {py_resps[5:6]}"))

        node_reqs = [
            {"id": 1, "method": "handshake", "params": {"host_api_version": 1, "required_capabilities": [], "optional_capabilities": []}},
            {"id": 2, "method": "plan_action", "params": {"action_id": "fill_missing_l10n", "targets": [{"path": csv_rel, "sha256": csv_sha}], "stage_dir": str(stage_dir)}},
            {"id": 3, "method": "plan_action", "params": {"action_id": "fill_missing_l10n", "targets": [{"path": "../../etc/passwd", "sha256": "deadbeef"}], "stage_dir": str(stage_dir)}},
        ]
        node_resps, node_rc, node_err = _spawn_and_exchange(["node", str(node_plugin), str(repo_dir)], repo_dir, node_reqs)

        act_schema = ep_map.get("file_action", {}).get("plan_action", {}).get("response_schema", {})
        ok_chain = False
        if len(node_resps) >= 3 and isinstance(tx_spec, dict):
            a_errs = validate_instance(node_resps[1], act_schema, "live_action")
            trav_blocked = node_resps[2].get("ok") is False and node_resps[2].get("error", {}).get("code") == "invalid_path"
            if not a_errs and trav_blocked:
                ops = node_resps[1]["result"]["operations"]
                orig_bytes = csv_file.read_bytes()
                tx = SimulatedTxEngine(repo_dir, state_dir, tx_spec)
                tx.commit("live_b1", ops)
                after_commit = csv_file.read_text(encoding="utf-8")
                tx_restarted = SimulatedTxEngine(repo_dir, state_dir, tx_spec)
                tx_restarted.undo("live_b1")
                after_undo = csv_file.read_bytes()
                ok_chain = ("TODO_ZH_TW" in after_commit) and (after_undo == orig_bytes)
        checks.append(("live_05_node_plan_action_to_tx_commit_and_undo", ok_chain, "ok" if ok_chain else f"node chain failed: {node_resps} {node_err}"))

        ok_eof = py_rc == 0 and node_rc == 0
        checks.append(("live_06_polyglot_eof_clean_exit", ok_eof, "ok" if ok_eof else f"rc py={py_rc} node={node_rc}"))

    passed = sum(1 for _, ok, _ in checks if ok)
    score = round(12.0 * (passed / len(checks)), 2)
    return score, {
        "score": score,
        "passed": passed,
        "total": len(checks),
        "failed": [f"{cid}:{msg}" for cid, ok, msg in checks if not ok],
    }
