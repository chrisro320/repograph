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
MESSAGES = {
    "zh-TW": {
        "invalid_sarif": "{tool} 未輸出 SARIF 2.1.0",
        "invalid_path": "不是有效的專案相對路徑：{name}",
        "no_fixes": "這些檔案沒有 ruff 能自動修正的地方",
        "fixed": "ruff 修正了 {fixed} 個檔案",
        "fixed_some": "ruff 修正了 {fixed} 個檔案，其餘 {unchanged} 個沒有需要修正的地方",
        "tool_missing": "找不到 ruff，無法自動修正。",
    },
    "zh-CN": {
        "invalid_sarif": "{tool} 未输出 SARIF 2.1.0",
        "invalid_path": "不是有效的项目相对路径：{name}",
        "no_fixes": "这些文件没有 ruff 能自动修复的地方",
        "fixed": "ruff 修复了 {fixed} 个文件",
        "fixed_some": "ruff 修复了 {fixed} 个文件，其余 {unchanged} 个没有需要修复的地方",
        "tool_missing": "找不到 ruff，无法自动修复。",
    },
    "en": {
        "invalid_sarif": "{tool} did not output SARIF 2.1.0",
        "invalid_path": "Invalid project-relative path: {name}",
        "no_fixes": "ruff found no automatic fixes for these files",
        "fixed": "ruff fixed {fixed} {fixed_files}",
        "fixed_some": "ruff fixed {fixed} {fixed_files}; {unchanged} {unchanged_files} needed no fixes",
        "tool_missing": "ruff not found. Cannot apply automatic fixes.",
    },
}


def tr(locale, key, **values):
    return MESSAGES.get(locale, MESSAGES["zh-TW"])[key].format(**values)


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


def findings_from_sarif(report, root, tool, locale="zh-TW"):
    if report.get("version") != "2.1.0":
        raise ValueError(tr(locale, "invalid_sarif", tool=tool))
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


def run_checks(root, scope_paths, locale="zh-TW"):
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
        findings.extend(findings_from_sarif(json.loads(process.stdout), root, tool, locale))
    return findings


def plan_action(root, executable, stage_dir, targets, locale="zh-TW"):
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
            raise ValueError(tr(locale, "invalid_path", name=name))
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
    key = "no_fixes" if not fixed else "fixed" if not unchanged else "fixed_some"
    summary = tr(locale, key, fixed=fixed, unchanged=unchanged,
                 fixed_files="file" if fixed == 1 else "files",
                 unchanged_files="file" if unchanged == 1 else "files")
    return {"summary": summary, "operations": operations}


def handle_request(root, request):
    method = request["method"]
    params = request["params"]
    locale = request.get("locale", "zh-TW")
    if not isinstance(locale, str):
        locale = "zh-TW"
    response = {"id": request["id"], "ok": False}
    if method == "handshake":
        if params["protocol_version"] != 1 or params["required_capabilities"]:
            return {**response, "error": {"code": "unsupported_capability"}}
        result = {"protocol_version": 1, "capabilities": [],
                  "ignored_optional_capabilities": params["optional_capabilities"]}
    elif method == "run_checks":
        result = {"findings": run_checks(root, params["scope_paths"], locale)}
    elif method == "plan_action" and params["action_id"] == "ruff_fix":
        executable = TOOL_DIR / "ruff"
        if not executable.is_file():
            return {**response, "error": {"code": "tool_missing", "message": tr(locale, "tool_missing")}}
        result = plan_action(root, executable, params["stage_dir"], params["targets"], locale)
    else:
        return {**response, "error": {"code": "unknown_method"}}
    return {**response, "ok": True, "result": result}


def main():
    root = Path(sys.argv[1]).resolve()
    for line in sys.stdin:
        print(json.dumps(handle_request(root, json.loads(line))), flush=True)


if __name__ == "__main__":
    main()
