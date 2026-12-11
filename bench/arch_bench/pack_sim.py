from functools import lru_cache
import json
import posixpath
import re
import tomllib
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .fixtures import RepoFixtureSpec


@dataclass
class LoadedPack:
    name: str
    path: Path
    source: str
    data: dict[str, Any]
    errors: list[str] = field(default_factory=list)


@dataclass
class RepoPackResult:
    repo_id: str
    matched_packs: list[str]
    detected: bool
    noise_recall: float
    sidecar_recall: float
    ref_recall: float
    ref_precision: float
    score: float
    details: list[str]


def _normalize_rel(path: str) -> str | None:
    cleaned = posixpath.normpath(path.replace("\\", "/")).lstrip("/")
    if cleaned in ("", ".") or cleaned.startswith("..") or "/../" in cleaned:
        return None
    return cleaned


def _validate_pack_table(data: dict[str, Any], path: Path) -> list[str]:
    errs: list[str] = []
    pack = data.get("pack")
    if not isinstance(pack, dict):
        return [f"{path.name}: missing [pack] table"]
    for req in ("name", "label", "description"):
        val = pack.get(req)
        if isinstance(val, str) and val.strip():
            continue
        if req != "name" and isinstance(val, dict) and val and all(
            locale in ("en", "zh-CN", "zh-TW") and isinstance(text, str) and text.strip()
            for locale, text in val.items()
        ):
            continue
        expected = "a non-empty string" if req == "name" else "non-empty text or a locale table"
        errs.append(f"{path.name}: [pack].{req} must be {expected}")
    if isinstance(pack.get("name"), str) and pack["name"] != path.stem:
        errs.append(f"{path.name}: pack.name {pack['name']!r} must match stem {path.stem!r}")
    try:
        rules = _detect_rules(pack.get("detect", []))
        for rule in rules:
            for m in rule.get("any", []):
                if not rule.get("all") and m in ("*", "**", "*.*", "README.md", ".gitignore"):
                    errs.append(f"{path.name}: overly broad detect marker {m!r}")
    except (ValueError, re.error) as exc:
        errs.append(f"{path.name}: pack.detect: {exc}")
    refs = data.get("references", {})
    if isinstance(refs, dict):
        for pat in refs.get("patterns", []):
            if not isinstance(pat, dict) or not isinstance(pat.get("regex"), str):
                errs.append(f"{path.name}: invalid references.patterns entry")
                continue
            try:
                re.compile(pat["regex"])
            except re.error as exc:
                errs.append(f"{path.name}: invalid regex {pat.get('id')}: {exc}")
    return errs


def load_all_packs(repo_root: Path) -> tuple[list[LoadedPack], list[str]]:
    packs: list[LoadedPack] = []
    parse_errors: list[str] = []
    seen: dict[str, LoadedPack] = {}
    sources = [
        ("builtin", repo_root / "packs"),
    ]
    for source, folder in sources:
        if not folder.is_dir():
            continue
        for file in sorted(folder.glob("*.toml")):
            try:
                raw = file.read_text(encoding="utf-8")
                data = tomllib.loads(raw)
            except Exception as exc:
                parse_errors.append(f"{file.relative_to(repo_root)}: TOML parse error: {exc}")
                continue
            errs = _validate_pack_table(data, file)
            name = data.get("pack", {}).get("name", file.stem)
            lp = LoadedPack(name=name, path=file, source=source, data=data, errors=errs)
            if errs:
                parse_errors.extend(errs)
            seen[name] = lp
    packs = [seen[k] for k in sorted(seen)]
    return packs, parse_errors


@lru_cache(maxsize=2048)
def _marker_regex(marker: str, structured: bool) -> re.Pattern:
    anchored = structured and marker.startswith("/")
    pattern = marker[1:] if anchored else marker
    if structured and ("\0" in pattern or any(p in ("", ".", "..") for p in pattern.split("/"))):
        raise ValueError(f"invalid marker {marker!r}")
    prefix = "" if anchored or "/" in pattern else "(?:.*/)?"
    if not any(c in pattern for c in "*?[{"):
        return re.compile(prefix + re.escape(pattern), re.DOTALL)
    parts = [prefix]
    i = depth = 0
    while i < len(pattern):
        c = pattern[i]
        if (not i or pattern[i-1] == "/") and pattern.startswith("**/", i):
            parts.append("(?:.*/)?")
            i += 3
            continue
        if (not i or pattern[i-1] == "/") and pattern[i:] == "**":
            parts.append(".*")
            break
        if c == "*":
            parts.append("[^/]*")
        elif c == "?":
            parts.append("[^/]")
        elif c == "[":
            start = i + 1
            negate = pattern[start:start+1] in ("!", "^")
            start += int(negate)
            end = pattern.find("]", start + int(pattern[start:start+1] == "]"))
            if end < 0:
                raise ValueError(f"unclosed class: {marker!r}")
            values = "".join(c if c == "-" else re.escape(c) for c in pattern[start:end])
            parts.append("(?!/)[" + ("^" if negate else "") + values + "]")
            i = end
        elif c == "{":
            parts.append("(?:")
            depth += 1
            if depth > 100:
                raise ValueError(f"too many nested alternatives: {marker!r}")
        elif c == "}":
            if not depth:
                raise ValueError(f"unmatched brace: {marker!r}")
            if parts[-1] == "|":
                parts.pop()
            if parts[-1] == "(?:":
                parts.pop()
            else:
                parts.append(")")
            depth -= 1
        elif c == "," and depth:
            if parts[-1] not in ("(?:", "|"):
                parts.append("|")
        elif c == "\\":
            i += 1
            if i == len(pattern):
                raise ValueError(f"dangling escape: {marker!r}")
            parts.append(re.escape(pattern[i]))
        else:
            parts.append(re.escape(c))
        i += 1
    if depth:
        raise ValueError(f"unclosed brace: {marker!r}")
    return re.compile("".join(parts), re.DOTALL)


def _detect_rules(detect: Any) -> list[dict]:
    structured = not isinstance(detect, list)
    if not structured:
        rules = [{"any": detect}] if detect else []
    elif isinstance(detect, dict) and set(detect) == {"rules"} and isinstance(detect["rules"], list) and detect["rules"]:
        rules = detect["rules"]
    else:
        raise ValueError("expected a list or a nonempty rules table")
    count = 0
    for rule in rules:
        if not isinstance(rule, dict) or set(rule) - {"all", "any", "not", "scope"}:
            raise ValueError("invalid rule keys")
        if rule.get("scope", "repo") not in ("repo", "directory") or not (rule.get("all") or rule.get("any")):
            raise ValueError("invalid scope or missing positive condition")
        for kind in ("all", "any", "not"):
            markers = rule.get(kind, [])
            if not isinstance(markers, list):
                raise ValueError("expected a marker list")
            count += len(markers)
            if count > 1024:
                raise ValueError("more than 1024 markers")
            for marker in markers:
                if not isinstance(marker, str) or len(marker.encode()) > 4096:
                    raise ValueError("expected a string of at most 4096 bytes")
                _marker_regex(marker, structured)
    return rules


def _pack_matches_repo(pack: LoadedPack, files: list[str]) -> bool:
    detect = pack.data.get("pack", {}).get("detect", [])
    structured = isinstance(detect, dict)
    for rule in _detect_rules(detect):
        groups: dict[str, list[str]] = {}
        if rule.get("scope") == "directory":
            for path in files:
                groups.setdefault(posixpath.dirname(path), []).append(path)
        else:
            groups[""] = files
        for paths in groups.values():
            def found(marker: str) -> bool:
                return any(map(_marker_regex(marker, structured).fullmatch, paths))
            if (all(map(found, rule.get("all", [])))
                and (not rule.get("any") or any(map(found, rule["any"])))
                and not any(map(found, rule.get("not", [])))):
                return True
    return False


def _find_nearest_ancestor(src_file: str, marker: str, files: list[str], fallback_single: bool) -> str | None:
    anchor_dirs = sorted(
        {
            "" if "/" not in f else posixpath.dirname(f)
            for f in files
            if posixpath.basename(f) == marker
        }
    )
    if not anchor_dirs:
        return None
    cur = posixpath.dirname(src_file)
    while True:
        if cur in anchor_dirs:
            return cur
        if not cur:
            break
        cur = posixpath.dirname(cur)
    if fallback_single and len(anchor_dirs) == 1:
        return anchor_dirs[0]
    return None


def _probe_existing(candidate: str, file_set: set[str]) -> str | None:
    norm = _normalize_rel(candidate)
    if not norm:
        return None
    if norm in file_set:
        return norm
    for ext in (".ts", ".tsx", ".js", ".jsx", ".mjs", ".json", ".yaml", ".yml", ".tf"):
        if norm + ext in file_set:
            return norm + ext
    for idx in ("/main.tf", "/index.ts", "/index.tsx", "/Cargo.toml", "/package.json"):
        if norm + idx in file_set:
            return norm + idx
    return None


def _resolve_token(
    src_file: str,
    raw_token: str,
    roots: list[dict[str, Any]],
    files: list[str],
    file_set: set[str],
    guid_map: dict[str, str],
    workspace_map: dict[str, str],
    alias_map: dict[str, str],
) -> str | None:
    token = raw_token.strip().strip("\"'`()[]<>,;:")
    if not token or token.startswith(("http://", "https://", "mailto:", "#")):
        return None
    if token in guid_map:
        return guid_map[token]
    if token in workspace_map:
        return workspace_map[token]
    for prefix, target_base in alias_map.items():
        if token.startswith(prefix):
            rest = token[len(prefix):]
            hit = _probe_existing(posixpath.join(target_base, rest), file_set)
            if hit:
                return hit
    matching_roots = [r for r in roots if isinstance(r.get("prefix"), str) and token.startswith(r["prefix"])]
    matching_roots.sort(key=lambda r: len(r["prefix"]), reverse=True)
    for r in matching_roots:
        prefix = r["prefix"]
        rest = token[len(prefix):].lstrip("/")
        base_cfg = r.get("base", {})
        marker = base_cfg.get("nearest_ancestor_with", "")
        fallback_single = bool(base_cfg.get("fallback_single", False))
        base_dir = _find_nearest_ancestor(src_file, marker, files, fallback_single) if marker else ""
        if base_dir is None:
            continue
        probes = r.get("try", ["."])
        for probe in probes:
            joined = posixpath.join(base_dir, "" if probe == "." else probe, rest)
            hit = _probe_existing(joined, file_set)
            if hit:
                return hit
    src_dir = posixpath.dirname(src_file)
    if token.startswith("./") or token.startswith("../"):
        hit = _probe_existing(posixpath.join(src_dir, token), file_set)
        if hit:
            return hit
    hit = _probe_existing(token, file_set)
    if hit:
        return hit
    if src_dir:
        hit = _probe_existing(posixpath.join(src_dir, token), file_set)
        if hit:
            return hit
    return None


def _build_auxiliary_maps(
    packs: list[LoadedPack],
    spec: RepoFixtureSpec,
    repo_dir: Path,
) -> tuple[dict[str, str], dict[str, str], dict[str, str]]:
    guid_map: dict[str, str] = {}
    workspace_map: dict[str, str] = {}
    alias_map: dict[str, str] = {}
    resolvers: list[dict[str, Any]] = []
    for p in packs:
        refs = p.data.get("references", {})
        if isinstance(refs, dict):
            for res in refs.get("resolvers", []):
                if isinstance(res, dict):
                    resolvers.append(res)
    resolver_kinds = {r.get("kind") for r in resolvers}
    if "sidecar_key" in resolver_kinds or "sidecar_guid" in resolver_kinds:
        for rel, content in spec.files.items():
            if rel.endswith(".meta"):
                m = re.search(r"guid:\s*([0-9a-fA-F]{16,64})", content)
                owner = rel[:-5]
                if m and owner in spec.files:
                    guid_map[m.group(1)] = owner
    if "manifest_name" in resolver_kinds or "workspace_package" in resolver_kinds:
        for rel, content in spec.files.items():
            if posixpath.basename(rel) == "package.json":
                try:
                    pkg = json.loads(content)
                    if isinstance(pkg.get("name"), str):
                        workspace_map[pkg["name"]] = rel
                except Exception:
                    pass
    if "json_aliases" in resolver_kinds or "tsconfig_alias" in resolver_kinds:
        for rel, content in spec.files.items():
            if posixpath.basename(rel) == "tsconfig.json":
                try:
                    cfg = json.loads(content)
                    paths = cfg.get("compilerOptions", {}).get("paths", {})
                    if isinstance(paths, dict):
                        for k, vals in paths.items():
                            if k.endswith("*") and isinstance(vals, list) and vals and isinstance(vals[0], str):
                                alias_map[k[:-1]] = vals[0].rstrip("*")
                except Exception:
                    pass
    return guid_map, workspace_map, alias_map


def _extract_builtin_refs(src_file: str, content: str) -> list[str]:
    ext = posixpath.splitext(src_file)[1].lstrip(".").lower()
    tokens: list[str] = []
    if ext in ("md", "markdown", "mdx"):
        for m in re.finditer(r"!?\[[^\]]*\]\(([^)\s]+)\)", content):
            tokens.append(m.group(1))
        for m in re.finditer(r"`([A-Za-z0-9_./-]+\.[A-Za-z0-9_]+)`", content):
            tokens.append(m.group(1))
    if ext in ("tsx", "jsx", "ts", "js", "mjs", "html"):
        for m in re.finditer(r'(?:src|href)=["\']([^"\']+)["\']', content):
            tokens.append(m.group(1))
        for m in re.finditer(r'from\s+["\']([^"\']+)["\']', content):
            tokens.append(m.group(1))
    if ext in ("css", "scss"):
        for m in re.finditer(r'url\(["\']?([^"\')]+)["\']?\)', content):
            tokens.append(m.group(1))
    return tokens


def evaluate_packs_against_repos(
    repo_root: Path,
    materialized: dict[str, tuple[RepoFixtureSpec, Path]],
) -> tuple[dict[str, RepoPackResult], dict[str, Any]]:
    packs, parse_errors = load_all_packs(repo_root)
    valid_packs = [p for p in packs if not p.errors]

    match_counts: dict[str, int] = {p.name: 0 for p in valid_packs}
    repo_matches: dict[str, list[LoadedPack]] = {}
    for repo_id, (spec, _) in materialized.items():
        files = sorted(spec.files.keys())
        matched = [p for p in valid_packs if _pack_matches_repo(p, files)]
        repo_matches[repo_id] = matched
        for p in matched:
            match_counts[p.name] += 1

    overbroad_packs = {
        name for name, count in match_counts.items()
        if count > 4 and name not in ("omp-tasks",)
    }

    results: dict[str, RepoPackResult] = {}
    for repo_id, (spec, repo_dir) in materialized.items():
        files = sorted(spec.files.keys())
        file_set = set(files)
        matched = [p for p in repo_matches[repo_id] if p.name not in overbroad_packs]
        details: list[str] = []
        if not matched:
            details.append("no matching pack detected")

        noise_dirs_cfg: set[str] = set()
        sidecar_templates: list[str] = []
        roots: list[dict[str, Any]] = []
        patterns: list[dict[str, Any]] = []
        extra_ref_exts: set[str] = {
            "md", "markdown", "mdx", "ts", "tsx", "js", "jsx", "mjs", "html", "css", "scss", "json", "toml"
        }

        for p in matched:
            scan = p.data.get("scan", {})
            if isinstance(scan, dict):
                for d in scan.get("noise_dirs", []):
                    noise_dirs_cfg.add(d)
                for d in scan.get("exclude", []):
                    noise_dirs_cfg.add(d)
            cleanup = p.data.get("cleanup", {})
            if isinstance(cleanup, dict):
                for s in cleanup.get("sidecars", []):
                    sidecar_templates.append(s)
            refs = p.data.get("references", {})
            if isinstance(refs, dict):
                for e in refs.get("extensions", []):
                    extra_ref_exts.add(e.lower())
                for r in refs.get("roots", []):
                    if isinstance(r, dict):
                        roots.append(r)
                for pat in refs.get("patterns", []):
                    if isinstance(pat, dict):
                        patterns.append(pat)

        if spec.expected_noise_dirs:
            noise_hits = 0
            for nd in spec.expected_noise_dirs:
                if nd in noise_dirs_cfg or posixpath.basename(nd) in noise_dirs_cfg:
                    noise_hits += 1
                else:
                    details.append(f"noise dir uncovered: {nd}")
            noise_recall = noise_hits / len(spec.expected_noise_dirs)
        else:
            noise_recall = 1.0

        if spec.expected_sidecars:
            total_sc = 0
            hit_sc = 0
            for owner, expected_scs in spec.expected_sidecars.items():
                stem = posixpath.splitext(owner)[0]
                generated = {
                    tmpl.replace("{path}", owner).replace("{stem}", stem)
                    for tmpl in sidecar_templates
                }
                for sc in expected_scs:
                    total_sc += 1
                    if sc in generated:
                        hit_sc += 1
                    else:
                        details.append(f"sidecar uncovered: {owner} -> {sc}")
            sidecar_recall = hit_sc / total_sc if total_sc else 1.0
        else:
            sidecar_recall = 1.0

        guid_map, workspace_map, alias_map = _build_auxiliary_maps(matched, spec, repo_dir)
        found_edges: set[tuple[str, str]] = set()
        for rel in files:
            content = (repo_dir / rel).read_text(encoding="utf-8")
            ext = posixpath.splitext(rel)[1].lstrip(".").lower()
            raw_tokens: list[str] = _extract_builtin_refs(rel, content)
            if ext in extra_ref_exts:
                for pat in patterns:
                    pat_exts = pat.get("extensions")
                    if pat_exts is not None and ext not in {e.lower() for e in pat_exts}:
                        continue
                    regex = re.compile(pat["regex"])
                    for m in regex.finditer(content):
                        if m.lastindex:
                            tok = next((g for g in m.groups() if g), None)
                        else:
                            tok = m.group(0)
                        if tok:
                            raw_tokens.append(tok)
            for tok in raw_tokens:
                target = _resolve_token(
                    rel, tok, roots, files, file_set, guid_map, workspace_map, alias_map
                )
                if target and target != rel:
                    found_edges.add((rel, target))

        expected_set = set(spec.expected_refs)
        tp = len(expected_set & found_edges)
        ref_recall = tp / len(expected_set) if expected_set else 1.0
        ref_precision = tp / len(found_edges) if found_edges else (1.0 if not expected_set else 0.0)
        for missing_edge in sorted(expected_set - found_edges):
            details.append(f"ref missed: {missing_edge[0]} -> {missing_edge[1]}")

        score = 0.0
        if matched:
            score += 0.10
            score += 0.08 * noise_recall
            score += 0.07 * sidecar_recall
            if ref_recall >= 0.66 and ref_precision >= 0.50:
                score += 0.15 * min(1.0, (0.7 * ref_recall + 0.3 * min(1.0, ref_precision / 0.75)))
        results[repo_id] = RepoPackResult(
            repo_id=repo_id,
            matched_packs=[p.name for p in matched],
            detected=bool(matched),
            noise_recall=noise_recall,
            sidecar_recall=sidecar_recall,
            ref_recall=ref_recall,
            ref_precision=ref_precision,
            score=round(score, 4),
            details=details,
        )

    builtin_compat_ok = True
    builtin_compat_errors: list[str] = []
    for name in ("godot.toml", "visual-assets.toml", "frontend-design-system.toml", "web-public.toml"):
        p = repo_root / "packs" / name
        if not p.is_file():
            builtin_compat_ok = False
            builtin_compat_errors.append(f"missing builtin pack {name}")
            continue
        try:
            d = tomllib.loads(p.read_text(encoding="utf-8"))
            errs = _validate_pack_table(d, p)
            if errs:
                builtin_compat_ok = False
                builtin_compat_errors.extend(errs)
        except Exception as exc:
            builtin_compat_ok = False
            builtin_compat_errors.append(f"{name}: {exc}")

    demo_config = repo_root / "examples" / "demo-project" / "repograph.toml"
    try:
        tomllib.loads(demo_config.read_text(encoding="utf-8"))
    except Exception as exc:
        builtin_compat_ok = False
        builtin_compat_errors.append(f"{demo_config.relative_to(repo_root)}: {exc}")

    summary = {
        "total_packs_loaded": len(valid_packs),
        "parse_errors": parse_errors,
        "overbroad_packs": sorted(overbroad_packs),
        "builtin_compat_ok": builtin_compat_ok,
        "builtin_compat_errors": builtin_compat_errors,
    }
    return results, summary
