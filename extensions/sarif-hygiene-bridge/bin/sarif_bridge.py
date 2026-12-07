#!/usr/bin/env python3
import json
import os
import subprocess
import sys
import unicodedata
from pathlib import Path
from urllib.parse import unquote, urlsplit


TOOL_DIR = Path("/usr/bin")
SEVERITY = {"error": "error", "warning": "warning", "note": "info", "none": "info"}


def relative_path(root, filename):
    path = Path(os.path.normpath(root / filename))
    if path == root or not path.is_relative_to(root):
        return None
    relative = path.relative_to(root).as_posix()
    if "\\" in relative or any(unicodedata.category(c) == "Cc" for c in relative):
        return None
    return relative


def artifact_path(root, tool, uri):
    if tool == "hadolint" and uri.startswith("/"):
        return relative_path(root, uri)
    parts = urlsplit(uri)
    if parts.scheme not in ("", "file") or parts.netloc not in ("", "localhost"):
        return None
    return relative_path(root, unquote(parts.path))


def findings_from_sarif(report, root, tool):
    if report.get("version") != "2.1.0":
        raise ValueError(f"{tool} 未輸出 SARIF 2.1.0")
    for run in report["runs"]:
        for result in run.get("results", ()):
            locations = result.get("locations")
            rule = result.get("ruleId")
            message = result.get("message", {}).get("text")
            if not locations or not rule or not message:
                continue
            physical = locations[0].get("physicalLocation", {})
            uri = physical.get("artifactLocation", {}).get("uri")
            path = artifact_path(root, tool, uri) if uri else None
            if path is None:
                continue
            finding = {
                "rule_id": f"{tool}/{rule}",
                "severity": SEVERITY[result.get("level", "warning")],
                "path": path,
                "message": message,
            }
            line = physical.get("region", {}).get("startLine")
            if type(line) is int and line > 0:
                finding["line"] = line
            yield finding


def is_python(path):
    return path.suffix.lower() in (".py", ".pyi", ".ipynb")


def is_dockerfile(path):
    name = path.name.lower()
    return any(name == base or name.startswith(base + ".") or name.endswith("." + base)
               for base in ("dockerfile", "containerfile"))


def run_checks(root, scope_paths):
    paths = [root / path for name in scope_paths if (path := relative_path(root, name))]
    findings = []
    for tool, args, matches in (
        ("ruff", ("check", "--output-format", "sarif", "--no-cache", "--no-fix"), is_python),
        ("hadolint", ("--format", "sarif"), is_dockerfile),
    ):
        executable = TOOL_DIR / tool
        if not executable.is_file():
            continue
        files = [path for path in paths if matches(path)]
        if not files:
            continue
        process = subprocess.run(
            [executable, *args, "--", *files], cwd=root, stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE, check=False,
        )
        findings.extend(findings_from_sarif(json.loads(process.stdout), root, tool))
    return findings


def plan_action(root, executable, stage_dir, targets):
    stage = Path(stage_dir).resolve(strict=True)
    operations = []
    for target in targets:
        digest = target["sha256"]
        if digest is None:
            continue
        name = target["path"]
        source = root / name
        original_path = source.resolve(strict=True)
        if relative_path(root, name) != name or not original_path.is_relative_to(root):
            raise ValueError(f"不是有效的專案相對路徑：{name}")
        original = original_path.read_bytes()
        process = subprocess.run(
            [executable, "check", "--fix", "--no-cache", "--exit-zero", "--no-unsafe-fixes",
             "--stdin-filename", source, "-"],
            cwd=root, input=original, stdout=subprocess.PIPE, check=True,
        )
        if process.stdout == original:
            continue
        staged_file = stage / name
        staged_file.parent.mkdir(parents=True, exist_ok=True)
        staged_file.write_bytes(process.stdout)
        operations.append({
            "op": "replace",
            "target_path": name,
            "expected_from_sha": digest,
            "staged_file": str(staged_file),
            "sidecars": [],
            "derived_from": None,
        })
    fixed = len(operations)
    unchanged = len(targets) - fixed
    summary = (
        "這些檔案沒有 ruff 能自動修正的地方" if not fixed
        else f"ruff 修正了 {fixed} 個檔案" if not unchanged
        else f"ruff 修正了 {fixed} 個檔案，其餘 {unchanged} 個沒有需要修正的地方"
    )
    return {"summary": summary, "operations": operations}


def handle_request(root, request):
    method = request["method"]
    params = request["params"]
    response = {"id": request["id"], "ok": False}
    if method == "handshake":
        if params["protocol_version"] != 1 or params["required_capabilities"]:
            return {**response, "error": {"code": "unsupported_capability"}}
        result = {"protocol_version": 1, "capabilities": [],
                  "ignored_optional_capabilities": params["optional_capabilities"]}
    elif method == "run_checks":
        result = {"findings": run_checks(root, params["scope_paths"])}
    elif method == "plan_action" and params["action_id"] == "ruff_fix":
        executable = TOOL_DIR / "ruff"
        if not executable.is_file():
            return {**response, "error": {"code": "tool_missing", "message": "找不到 ruff，無法自動修正。"}}
        result = plan_action(root, executable, params["stage_dir"], params["targets"])
    else:
        return {**response, "error": {"code": "unknown_method"}}
    return {**response, "ok": True, "result": result}


def main():
    root = Path(sys.argv[1]).resolve()
    for line in sys.stdin:
        print(json.dumps(handle_request(root, json.loads(line))), flush=True)


if __name__ == "__main__":
    main()
