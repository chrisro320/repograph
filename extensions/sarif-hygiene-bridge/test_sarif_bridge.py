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
