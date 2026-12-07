import hashlib
import json
import os
import posixpath
import shutil
import tempfile
from pathlib import Path
from typing import Any


def _sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _safe_rel(rel: str) -> bool:
    if not rel or rel.startswith("/") or "\\" in rel or any(ord(c) < 32 for c in rel):
        return False
    parts = rel.split("/")
    if ".." in parts or posixpath.normpath(rel).startswith(".."):
        return False
    return True


class SimulatedTxEngine:
    def __init__(self, repo_dir: Path, state_dir: Path, spec: dict[str, Any], read_only: bool = False) -> None:
        self.repo_dir = repo_dir.resolve()
        self.state_dir = state_dir.resolve()
        self.spec = spec
        self.read_only = read_only
        self.tx_dir = self.state_dir / "tx"
        self.tx_dir.mkdir(parents=True, exist_ok=True)
        self.lineage: dict[str, str] = {}

    def _resolve_in_repo(self, rel: str) -> Path:
        if not _safe_rel(rel):
            raise ValueError(f"unsafe path: {rel}")
        target = self.repo_dir / rel
        if target.is_symlink():
            raise ValueError(f"symlink rejected: {rel}")
        parent = target.parent
        if parent.exists():
            resolved_parent = parent.resolve()
            if not str(resolved_parent).startswith(str(self.repo_dir)):
                raise ValueError(f"parent escape: {rel}")
        return target

    def commit(
        self,
        batch_id: str,
        operations: list[dict[str, Any]],
        crash_after_ops: int | None = None,
    ) -> dict[str, Any]:
        if self.read_only and self.spec.get("read_only_blocks_commit") is True:
            raise PermissionError("read_only_blocked")
        if self.spec.get("require_preimage_sha256") is not True:
            raise RuntimeError("spec missing require_preimage_sha256")

        batch_dir = self.tx_dir / batch_id
        backup_dir = batch_dir / "backup"
        backup_dir.mkdir(parents=True, exist_ok=True)
        journal_path = batch_dir / "journal.json"

        resolved_ops: list[dict[str, Any]] = []
        for op in operations:
            rel = op["target_path"]
            target = self._resolve_in_repo(rel)
            kind = op["op"]
            if kind == "replace":
                if not target.is_file():
                    raise FileNotFoundError(rel)
                cur_sha = _sha256_file(target)
                if cur_sha != op.get("expected_from_sha"):
                    raise RuntimeError(f"preimage_conflict:{rel}")
                staged = Path(op["staged_file"])
                to_sha = _sha256_file(staged)
                sidecars = []
                for sc_rel in op.get("sidecars", []):
                    sc_path = self._resolve_in_repo(sc_rel)
                    if sc_path.is_file():
                        sidecars.append(sc_rel)
                resolved_ops.append({
                    "op": kind,
                    "target_path": rel,
                    "from_sha": cur_sha,
                    "to_sha": to_sha,
                    "staged_file": str(staged),
                    "sidecars": sidecars,
                    "derived_from": op.get("derived_from"),
                })
            elif kind == "create":
                if target.exists():
                    raise RuntimeError(f"destination_exists:{rel}")
                staged = Path(op["staged_file"])
                to_sha = _sha256_file(staged)
                resolved_ops.append({
                    "op": kind,
                    "target_path": rel,
                    "from_sha": None,
                    "to_sha": to_sha,
                    "staged_file": str(staged),
                    "sidecars": [],
                    "derived_from": op.get("derived_from"),
                })

        journal = {"batch_id": batch_id, "state": "pending", "operations": resolved_ops}
        for rop in resolved_ops:
            if rop["op"] == "replace":
                src = self.repo_dir / rop["target_path"]
                dst = backup_dir / rop["target_path"]
                dst.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(src, dst)
                for sc_rel in rop["sidecars"]:
                    sc_src = self.repo_dir / sc_rel
                    sc_dst = backup_dir / sc_rel
                    sc_dst.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(sc_src, sc_dst)
        journal_path.write_text(json.dumps(journal), encoding="utf-8")

        applied = 0
        for rop in resolved_ops:
            target = self.repo_dir / rop["target_path"]
            target.parent.mkdir(parents=True, exist_ok=True)
            tmp_target = target.parent / f".tx_tmp_{batch_id}_{applied}"
            shutil.copyfile(rop["staged_file"], tmp_target)
            os.replace(tmp_target, target)
            applied += 1
            if crash_after_ops is not None and applied == crash_after_ops:
                raise SystemError("simulated_crash_mid_batch")

        journal["state"] = "applied"
        journal_path.write_text(json.dumps(journal), encoding="utf-8")
        for rop in resolved_ops:
            if rop.get("derived_from"):
                self.lineage[rop["target_path"]] = rop["derived_from"]
        return journal

    def recover_pending(self) -> list[str]:
        recovered: list[str] = []
        if self.spec.get("wal_recovery_on_startup") is not True:
            return recovered
        for batch_dir in sorted(self.tx_dir.iterdir()):
            jp = batch_dir / "journal.json"
            if not jp.is_file():
                continue
            j = json.loads(jp.read_text(encoding="utf-8"))
            if j.get("state") != "pending":
                continue
            backup_dir = batch_dir / "backup"
            for rop in reversed(j["operations"]):
                target = self.repo_dir / rop["target_path"]
                if rop["op"] == "replace":
                    bk = backup_dir / rop["target_path"]
                    if bk.is_file():
                        tmp = target.parent / ".tx_rec_tmp"
                        shutil.copyfile(bk, tmp)
                        os.replace(tmp, target)
                    for sc_rel in rop.get("sidecars", []):
                        sc_bk = backup_dir / sc_rel
                        if sc_bk.is_file():
                            sc_t = self.repo_dir / sc_rel
                            tmp_sc = sc_t.parent / ".tx_rec_sc"
                            shutil.copyfile(sc_bk, tmp_sc)
                            os.replace(tmp_sc, sc_t)
                elif rop["op"] == "create":
                    if target.is_file():
                        target.unlink()
            j["state"] = "aborted"
            jp.write_text(json.dumps(j), encoding="utf-8")
            recovered.append(j["batch_id"])
        return recovered

    def undo(self, batch_id: str) -> dict[str, Any]:
        if self.read_only and self.spec.get("read_only_blocks_undo") is True:
            raise PermissionError("read_only_blocked")
        batch_dir = self.tx_dir / batch_id
        jp = batch_dir / "journal.json"
        j = json.loads(jp.read_text(encoding="utf-8"))
        if j.get("state") != "applied":
            raise RuntimeError("batch_not_applied")
        for rop in j["operations"]:
            target = self.repo_dir / rop["target_path"]
            if not target.is_file() or _sha256_file(target) != rop["to_sha"]:
                raise RuntimeError(f"undo_conflict:{rop['target_path']}")
        backup_dir = batch_dir / "backup"
        for rop in reversed(j["operations"]):
            target = self.repo_dir / rop["target_path"]
            if rop["op"] == "replace":
                bk = backup_dir / rop["target_path"]
                tmp = target.parent / f".tx_undo_{batch_id}"
                shutil.copyfile(bk, tmp)
                os.replace(tmp, target)
            elif rop["op"] == "create":
                target.unlink()
        j["state"] = "restored"
        jp.write_text(json.dumps(j), encoding="utf-8")
        return j


def run_tx_engine_simulation(tx_spec: dict[str, Any] | None) -> tuple[float, dict[str, Any]]:
    if not isinstance(tx_spec, dict):
        return 0.0, {"score": 0.0, "passed": 0, "total": 8, "failed": ["missing tx-engine-spec.json"]}

    required_states = {"pending", "applied", "restored", "aborted"}
    spec_ok = (
        required_states.issubset(set(tx_spec.get("states", [])))
        and tx_spec.get("require_preimage_sha256") is True
        and tx_spec.get("wal_recovery_on_startup") is True
        and tx_spec.get("cross_restart_undo") is True
        and tx_spec.get("preserve_sidecars") is True
        and tx_spec.get("read_only_blocks_commit") is True
        and tx_spec.get("read_only_blocks_undo") is True
        and tx_spec.get("reject_symlinks_and_traversal") is True
    )
    if not spec_ok:
        return 0.0, {"score": 0.0, "passed": 0, "total": 8, "failed": ["tx-engine-spec.json incomplete"]}

    results: list[tuple[str, bool]] = []
    with tempfile.TemporaryDirectory(prefix="repograph-tx-sim-") as tmp:
        root = Path(tmp)

        r1, s1, st1 = root / "r1", root / "s1", root / "st1"
        r1.mkdir()
        st1.mkdir()
        (r1 / "a.png").write_bytes(b"ORIG_A")
        (r1 / "a.png.import").write_bytes(b"SIDECAR_A")
        (st1 / "a.png").write_bytes(b"NEW_A")
        (st1 / "b.png").write_bytes(b"NEW_B")
        tx1 = SimulatedTxEngine(r1, s1, tx_spec)
        try:
            tx1.commit("b1", [
                {"op": "replace", "target_path": "a.png", "expected_from_sha": _sha256_file(r1 / "a.png"), "staged_file": str(st1 / "a.png"), "sidecars": ["a.png.import"], "derived_from": "cand/a_v2.png"},
                {"op": "create", "target_path": "b.png", "staged_file": str(st1 / "b.png"), "derived_from": "cand/b.png"},
            ])
            ok1 = (r1 / "a.png").read_bytes() == b"NEW_A" and (r1 / "a.png.import").read_bytes() == b"SIDECAR_A" and (r1 / "b.png").read_bytes() == b"NEW_B" and tx1.lineage.get("a.png") == "cand/a_v2.png"
        except Exception:
            ok1 = False
        results.append(("tx_01_happy_replace_create_sidecar_lineage", ok1))

        r2, s2, st2 = root / "r2", root / "s2", root / "st2"
        r2.mkdir()
        st2.mkdir()
        (r2 / "f1.png").write_bytes(b"F1_OLD")
        (r2 / "f2.png").write_bytes(b"F2_EXTERNAL_EDIT")
        (st2 / "f1.png").write_bytes(b"F1_NEW")
        (st2 / "f2.png").write_bytes(b"F2_NEW")
        tx2 = SimulatedTxEngine(r2, s2, tx_spec)
        ok2 = False
        try:
            tx2.commit("b2", [
                {"op": "replace", "target_path": "f1.png", "expected_from_sha": _sha256_file(r2 / "f1.png"), "staged_file": str(st2 / "f1.png")},
                {"op": "replace", "target_path": "f2.png", "expected_from_sha": hashlib.sha256(b"F2_STALE").hexdigest(), "staged_file": str(st2 / "f2.png")},
            ])
        except RuntimeError as exc:
            ok2 = "preimage_conflict" in str(exc) and (r2 / "f1.png").read_bytes() == b"F1_OLD" and (r2 / "f2.png").read_bytes() == b"F2_EXTERNAL_EDIT"
        results.append(("tx_02_stale_preimage_all_or_nothing_abort", ok2))

        r3, s3, st3 = root / "r3", root / "s3", root / "st3"
        r3.mkdir()
        st3.mkdir()
        (r3 / "x.png").write_bytes(b"X_ORIG")
        (r3 / "x.png.uid").write_bytes(b"UID_X")
        (r3 / "y.png").write_bytes(b"Y_ORIG")
        (st3 / "x.png").write_bytes(b"X_NEW")
        (st3 / "y.png").write_bytes(b"Y_NEW")
        tx3 = SimulatedTxEngine(r3, s3, tx_spec)
        try:
            tx3.commit("b3", [
                {"op": "replace", "target_path": "x.png", "expected_from_sha": _sha256_file(r3 / "x.png"), "staged_file": str(st3 / "x.png"), "sidecars": ["x.png.uid"]},
                {"op": "replace", "target_path": "y.png", "expected_from_sha": _sha256_file(r3 / "y.png"), "staged_file": str(st3 / "y.png")},
            ], crash_after_ops=1)
            ok3 = False
        except SystemError:
            tx3_restarted = SimulatedTxEngine(r3, s3, tx_spec)
            rec = tx3_restarted.recover_pending()
            ok3 = rec == ["b3"] and (r3 / "x.png").read_bytes() == b"X_ORIG" and (r3 / "x.png.uid").read_bytes() == b"UID_X" and (r3 / "y.png").read_bytes() == b"Y_ORIG"
        results.append(("tx_03_mid_batch_crash_wal_recovery", ok3))

        tx1_restarted = SimulatedTxEngine(r1, s1, tx_spec)
        try:
            tx1_restarted.undo("b1")
            ok4 = (r1 / "a.png").read_bytes() == b"ORIG_A" and not (r1 / "b.png").exists() and (r1 / "a.png.import").read_bytes() == b"SIDECAR_A"
        except Exception:
            ok4 = False
        results.append(("tx_04_cross_restart_whole_batch_undo", ok4))

        r5, s5, st5 = root / "r5", root / "s5", root / "st5"
        r5.mkdir()
        st5.mkdir()
        (r5 / "z.png").write_bytes(b"Z_ORIG")
        (st5 / "z.png").write_bytes(b"Z_APPLIED")
        tx5 = SimulatedTxEngine(r5, s5, tx_spec)
        tx5.commit("b5", [{"op": "replace", "target_path": "z.png", "expected_from_sha": _sha256_file(r5 / "z.png"), "staged_file": str(st5 / "z.png")}])
        (r5 / "z.png").write_bytes(b"Z_USER_EDITED_AFTER")
        ok5 = False
        try:
            tx5.undo("b5")
        except RuntimeError as exc:
            ok5 = "undo_conflict" in str(exc) and (r5 / "z.png").read_bytes() == b"Z_USER_EDITED_AFTER"
        results.append(("tx_05_post_apply_external_edit_blocks_undo", ok5))

        tx_ro = SimulatedTxEngine(r5, s5, tx_spec, read_only=True)
        ro_commit_blocked = False
        ro_undo_blocked = False
        try:
            tx_ro.commit("b6", [{"op": "create", "target_path": "new.png", "staged_file": str(st5 / "z.png")}])
        except PermissionError:
            ro_commit_blocked = True
        try:
            tx_ro.undo("b5")
        except PermissionError:
            ro_undo_blocked = True
        results.append(("tx_06_read_only_blocks_commit_and_undo", ro_commit_blocked and ro_undo_blocked))

        r7, s7, st7 = root / "r7", root / "s7", root / "st7"
        r7.mkdir()
        st7.mkdir()
        (root / "outside.txt").write_bytes(b"SECRET")
        os.symlink(root / "outside.txt", r7 / "link.txt")
        (st7 / "pwn.txt").write_bytes(b"PWN")
        tx7 = SimulatedTxEngine(r7, s7, tx_spec)
        trav_rejected = False
        sym_rejected = False
        try:
            tx7.commit("b7a", [{"op": "create", "target_path": "../escape.txt", "staged_file": str(st7 / "pwn.txt")}])
        except ValueError:
            trav_rejected = True
        try:
            tx7.commit("b7b", [{"op": "replace", "target_path": "link.txt", "expected_from_sha": hashlib.sha256(b"SECRET").hexdigest(), "staged_file": str(st7 / "pwn.txt")}])
        except ValueError:
            sym_rejected = True
        results.append(("tx_07_traversal_and_symlink_rejection", trav_rejected and sym_rejected and (root / "outside.txt").read_bytes() == b"SECRET"))

        r8, s8, st8 = root / "r8", root / "s8", root / "st8"
        r8.mkdir()
        st8.mkdir()
        (r8 / "asset.png").write_bytes(b"ASSET_V1")
        (r8 / "asset.png.meta").write_bytes(b"guid: 1234")
        (st8 / "asset.png").write_bytes(b"ASSET_V2")
        tx8 = SimulatedTxEngine(r8, s8, tx_spec)
        tx8.commit("b8", [{"op": "replace", "target_path": "asset.png", "expected_from_sha": _sha256_file(r8 / "asset.png"), "staged_file": str(st8 / "asset.png"), "sidecars": ["asset.png.meta"]}])
        results.append(("tx_08_sidecar_preservation_on_replace", (r8 / "asset.png").read_bytes() == b"ASSET_V2" and (r8 / "asset.png.meta").read_bytes() == b"guid: 1234"))

    passed = sum(1 for _, ok in results if ok)
    score = round(10.0 * (passed / len(results)), 2)
    return score, {
        "score": score,
        "passed": passed,
        "total": len(results),
        "failed": [name for name, ok in results if not ok],
    }
