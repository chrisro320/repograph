import hashlib
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from bin import sarif_bridge


def diagnostic(level, uri=None, line=None):
    result = {"ruleId": "test-rule", "level": level, "message": {"text": "Test message"}}
    if uri is not None:
        region = {} if line is None else {"startLine": line, "startColumn": 7}
        result["locations"] = [{"physicalLocation": {
            "artifactLocation": {"uri": uri}, "region": region,
        }}]
    return result


def report(*results):
    return {"version": "2.1.0", "runs": [{"results": results}]}


class SarifBridgeTest(unittest.TestCase):
    def test_paths_levels_and_missing_location(self):
        root = Path("/repo")
        sarif = report(
            diagnostic("error", "file:///repo/src/a%20b.py", 4),
            diagnostic("warning", "src/b.py", 2),
            diagnostic("note", "src/c.py"),
            diagnostic("none", "./src/d.py", 1),
            diagnostic("error"),
            diagnostic("error", "file:///outside.py", 1),
        )
        findings = list(sarif_bridge.findings_from_sarif(sarif, root, "ruff"))
        self.assertEqual(findings, [
            {"rule_id": "ruff/test-rule", "severity": "error", "path": "src/a b.py", "line": 4, "message": "Test message"},
            {"rule_id": "ruff/test-rule", "severity": "warning", "path": "src/b.py", "line": 2, "message": "Test message"},
            {"rule_id": "ruff/test-rule", "severity": "info", "path": "src/c.py", "message": "Test message"},
            {"rule_id": "ruff/test-rule", "severity": "info", "path": "src/d.py", "line": 1, "message": "Test message"},
        ])

    def test_missing_tool_does_not_stop_other_tool(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            tools = root / "tools"
            tools.mkdir()
            dockerfile = "release#100%20.Dockerfile"
            scope = ["main.py", dockerfile, "readme.md"]
            for name in scope:
                (root / name).touch()
            with patch.object(sarif_bridge, "TOOL_DIR", tools):
                self.assertEqual(sarif_bridge.run_checks(root, scope), [])
                hadolint = tools / "hadolint"
                sarif = json.dumps(report(diagnostic("warning", str(root / dockerfile), 1)))
                hadolint.write_text(
                    f"#!{sys.executable}\nimport sys\n"
                    f"assert sys.argv[4:] == {[str(root / dockerfile)]!r}\n"
                    f"print({sarif!r})\nraise SystemExit(1)\n",
                    encoding="utf-8",
                )
                hadolint.chmod(0o700)
                self.assertEqual(sarif_bridge.run_checks(root, ["main.py"]), [])
                self.assertEqual(sarif_bridge.run_checks(root, scope), [
                    {"rule_id": "hadolint/test-rule", "severity": "warning", "path": dockerfile,
                     "line": 1, "message": "Test message"},
                ])

    def test_ruff_fix_stages_only_changed_files(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp) / "repo"
            (root / "src").mkdir(parents=True)
            stage = Path(temp) / "stage"
            stage.mkdir()
            tools = Path(temp) / "tools"
            tools.mkdir()
            ruff = tools / "ruff"
            ruff.write_text(
                f"#!{sys.executable}\nimport sys\n"
                "content = sys.stdin.buffer.read()\n"
                "sys.stdout.buffer.write(content.removeprefix(b'import os\\n'))\n",
                encoding="utf-8",
            )
            ruff.chmod(0o700)
            fixable = root / "src" / "with space.py"
            clean = root / "clean.py"
            original = b"import os\nprint('hello')\n"
            fixed = b"print('hello')\n"
            fixable.write_bytes(original)
            clean.write_bytes(fixed)
            digest = hashlib.sha256(original).hexdigest()
            clean_target = {"path": "clean.py", "sha256": hashlib.sha256(fixed).hexdigest()}
            request = {"id": 2, "method": "plan_action", "params": {
                "action_id": "ruff_fix", "source": {"kind": "worktree_file"},
                "stage_dir": str(stage),
                "targets": [{"path": "src/with space.py", "sha256": digest}, clean_target],
            }}
            staged = stage / "src" / "with space.py"
            with patch.object(sarif_bridge, "TOOL_DIR", tools):
                result = sarif_bridge.handle_request(root, request)
                self.assertEqual(result, {"id": 2, "ok": True, "result": {
                    "summary": "ruff 修正了 1 個檔案，其餘 1 個沒有需要修正的地方",
                    "operations": [{
                        "op": "replace", "target_path": "src/with space.py",
                        "expected_from_sha": digest, "staged_file": str(staged),
                        "sidecars": [], "derived_from": None,
                    }],
                }})
                request["params"]["targets"] = [clean_target]
                result = sarif_bridge.handle_request(root, request)
                self.assertEqual(result["result"]["operations"], [])
            self.assertEqual(staged.read_bytes(), fixed)
            self.assertFalse((stage / "clean.py").exists())
            self.assertEqual(fixable.read_bytes(), original)
            self.assertEqual(clean.read_bytes(), fixed)

    def test_ruff_fix_reports_missing_tool(self):
        with tempfile.TemporaryDirectory() as temp:
            with patch.object(sarif_bridge, "TOOL_DIR", Path(temp)):
                result = sarif_bridge.handle_request(Path(temp), {
                    "id": 2, "method": "plan_action", "params": {
                        "action_id": "ruff_fix", "source": {"kind": "worktree_file"},
                        "stage_dir": temp, "targets": [{"path": "main.py", "sha256": "0" * 64}],
                    },
                })
            self.assertFalse(result["ok"])
            self.assertEqual(result["error"]["code"], "tool_missing")
