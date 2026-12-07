#!/usr/bin/env python3
import csv
import json
import posixpath
import sys
from pathlib import Path

SUPPORTED_CAPS = {"extract_csv_l10n", "git_blob_source"}


def safe_rel(rel: str) -> bool:
    if not isinstance(rel, str) or not rel or rel.startswith("/") or "\\" in rel or any(ord(c) < 32 for c in rel):
        return False
    parts = rel.split("/")
    if ".." in parts or posixpath.normpath(rel).startswith(".."):
        return False
    return True


def resolve_repo_file(repo_root: Path, rel: str) -> Path | None:
    if not safe_rel(rel):
        return None
    full = (repo_root / rel).resolve()
    root_resolved = repo_root.resolve()
    if not str(full).startswith(str(root_resolved) + "/") or not full.is_file():
        return None
    return full


def emit(obj: dict) -> None:
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def handle_request(repo_root: Path, req: dict) -> dict:
    rid = req.get("id", 0)
    method = req.get("method")
    params = req.get("params", {})

    if method == "handshake":
        required = params.get("required_capabilities", [])
        optional = params.get("optional_capabilities", [])
        unsupported = [c for c in required if c not in SUPPORTED_CAPS]
        if unsupported:
            return {"id": rid, "ok": False, "error": {"code": "unsupported_capability", "message": f"unsupported: {unsupported}"}}
        ignored = [c for c in optional if c not in SUPPORTED_CAPS]
        return {
            "id": rid,
            "ok": True,
            "result": {
                "protocol_version": 1,
                "capabilities": sorted(SUPPORTED_CAPS),
                "ignored_optional_capabilities": ignored,
            },
        }

    if method == "extract_batch":
        source = params.get("source")
        items = []
        for entry in params.get("files", []):
            rel = entry.get("path", "")
            if not safe_rel(rel):
                return {"id": rid, "ok": False, "error": {"code": "invalid_path", "message": f"unsafe path: {rel}"}}
            if isinstance(source, dict) and source.get("kind") == "git_blob" and isinstance(source.get("snapshot_path"), str):
                target = Path(source["snapshot_path"])
                if not target.is_file():
                    return {"id": rid, "ok": False, "error": {"code": "invalid_path", "message": "missing git_blob snapshot"}}
            else:
                target = resolve_repo_file(repo_root, rel)
                if target is None:
                    return {"id": rid, "ok": False, "error": {"code": "invalid_path", "message": f"unresolvable path: {rel}"}}
            with target.open("r", encoding="utf-8", newline="") as fh:
                rows = list(csv.DictReader(fh))
            empty_cells = sum(1 for r in rows for v in r.values() if v is not None and v.strip() == "")
            items.append({
                "path": rel,
                "facets": {"row_count": len(rows), "empty_cells": empty_cells},
                "refs": [],
            })
        return {"id": rid, "ok": True, "result": {"items": items}}

    if method == "run_checks":
        findings = []
        for rel in params.get("scope_paths", []):
            target = resolve_repo_file(repo_root, rel)
            if target is None:
                return {"id": rid, "ok": False, "error": {"code": "invalid_path", "message": f"unsafe path: {rel}"}}
            with target.open("r", encoding="utf-8", newline="") as fh:
                reader = csv.DictReader(fh)
                for idx, row in enumerate(reader, start=2):
                    for col, val in row.items():
                        if val is not None and val.strip() == "":
                            findings.append({
                                "rule_id": "ref/csv-empty-cell",
                                "severity": "error",
                                "path": rel,
                                "line": idx,
                                "message": f"Empty value in column {col} for key {row.get('key', '')}",
                                "quick_fix_action": "fill_missing_l10n",
                            })
        return {"id": rid, "ok": True, "result": {"findings": findings}}

    return {"id": rid, "ok": False, "error": {"code": "unknown_method", "message": str(method)}}


def main() -> int:
    repo_root = Path(sys.argv[1]) if len(sys.argv) > 1 else Path.cwd()
    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            if not isinstance(req, dict):
                raise ValueError("request must be object")
        except Exception:
            emit({"id": 0, "ok": False, "error": {"code": "malformed_json", "message": "invalid NDJSON request"}})
            continue
        emit(handle_request(repo_root, req))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
