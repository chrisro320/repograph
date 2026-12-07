#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { createInterface } from "node:readline";

const repoRoot = resolve(process.argv[2] || process.cwd());

function isSafeRel(rel) {
  if (typeof rel !== "string" || !rel || rel.startsWith("/") || rel.includes("\\")) {
    return false;
  }
  for (let i = 0; i < rel.length; i += 1) {
    if (rel.charCodeAt(i) < 32) {
      return false;
    }
  }
  const parts = rel.split("/");
  if (parts.includes("..") || posix.normalize(rel).startsWith("..")) {
    return false;
  }
  return true;
}

function resolveRepoFile(rel) {
  if (!isSafeRel(rel)) {
    return null;
  }
  const full = resolve(repoRoot, rel);
  if (!full.startsWith(repoRoot + "/")) {
    return null;
  }
  return full;
}

function emit(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

function handleRequest(req) {
  const id = req.id || 0;
  const method = req.method;
  const params = req.params || {};

  if (method === "handshake") {
    const capabilities = ["stage_csv_l10n"];
    const unsupported = (params.required_capabilities || []).filter(cap => !capabilities.includes(cap));
    if (unsupported.length) {
      return { id, ok: false, error: { code: "unsupported_capability", message: `unsupported: ${unsupported.join(", ")}` } };
    }
    return {
      id,
      ok: true,
      result: {
        protocol_version: 1,
        capabilities,
        ignored_optional_capabilities: (params.optional_capabilities || []).filter(cap => !capabilities.includes(cap)),
      },
    };
  }

  if (method === "plan_action") {
    const stageDir = params.stage_dir;
    if (typeof stageDir !== "string" || !stageDir) {
      return { id, ok: false, error: { code: "invalid_target", message: "missing stage_dir" } };
    }
    mkdirSync(stageDir, { recursive: true });
    const operations = [];
    for (const target of params.targets || []) {
      const full = resolveRepoFile(target.path);
      if (!full) {
        return { id, ok: false, error: { code: "invalid_path", message: `unsafe path: ${target.path}` } };
      }
      const raw = readFileSync(full, "utf-8");
      const lines = raw.split(/\r?\n/);
      const updated = lines.map((line, idx) => {
        if (idx === 0 || !line) {
          return line;
        }
        return line.endsWith(",") ? `${line}TODO_ZH_TW` : line;
      }).join("\n");
      const stagedFile = join(stageDir, target.path);
      mkdirSync(dirname(stagedFile), { recursive: true });
      writeFileSync(stagedFile, updated, "utf-8");
      operations.push({
        op: "replace",
        target_path: target.path,
        expected_from_sha: target.sha256,
        staged_file: stagedFile,
      });
    }
    return {
      id,
      ok: true,
      result: {
        summary: "Staged localization placeholder fill",
        operations,
      },
    };
  }

  return { id, ok: false, error: { code: "unknown_method", message: String(method) } };
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) {
    return;
  }
  try {
    const req = JSON.parse(trimmed);
    emit(handleRequest(req));
  } catch {
    emit({ id: 0, ok: false, error: { code: "malformed_json", message: "invalid NDJSON request" } });
  }
});
