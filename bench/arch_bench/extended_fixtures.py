import json
import posixpath
import re
from pathlib import Path
from typing import Any

from .fixtures import RepoFixtureSpec
from .pack_sim import LoadedPack, _pack_matches_repo, _resolve_token, _extract_builtin_refs, _build_auxiliary_maps, load_all_packs


def extended_archetype_specs() -> tuple[RepoFixtureSpec, ...]:
    return (
        RepoFixtureSpec(
            id="11_hybrid_fullstack_game",
            title="Hybrid Game Engine + Web Prototype + Docs + Tasks Repository",
            category="hybrid-multi-stack",
            files={
                "project.godot": '[application]\nconfig/name="HybridGame"\n',
                "game/scenes/battle.tscn": '[gd_scene format=3]\n[ext_resource type="Texture2D" path="res://game/assets/hero_albedo.png" id="1"]\n[ext_resource type="Shader" path="res://game/shaders/water.gdshader" id="2"]\n',
                "game/shaders/water.gdshader": "shader_type spatial;\nvoid fragment() { ALBEDO = vec3(0.1, 0.4, 0.8); }\n",
                "game/assets/hero_albedo.png": "PNG_ALBEDO",
                "game/assets/hero_albedo.png.import": "[remap]\n",
                "game/assets/hero_albedo.png.uid": "uid://hero_albedo\n",
                "game/assets/hero_normal.png": "PNG_NORMAL",
                "game/assets/hero_roughness.png": "PNG_ROUGHNESS",
                "game/assets/sky_env.ktx2": "KTX2_GPU_TEXTURE_HEADER",
                "prototype/package.json": '{"name": "proto-web", "private": true}\n',
                "prototype/tsconfig.json": '{"compilerOptions": {"paths": {"@/*": ["src/*"]}}}\n',
                "prototype/src/Hud.tsx": 'import { Bar } from "@/Bar";\nexport const Hud = () => <img src="/hud/frame.png" />;\n',
                "prototype/src/Bar.tsx": "export const Bar = () => null;\n",
                "prototype/public/hud/frame.png": "PNG_HUD_FRAME",
                "prototype/public/anim/banner.riv": "RIVE_BINARY_HEADER",
                ".tasks/lessons.md": "# Lessons\n",
                ".tasks/01-hud-sync/TASK.md": "---\ntitle: Sync HUD\nstatus: active\n---\n",
                ".godot/imported/hero.ctex": "CACHE",
                "prototype/dist/bundle.js": "DIST",
            },
            expected_refs=(
                ("game/scenes/battle.tscn", "game/assets/hero_albedo.png"),
                ("game/scenes/battle.tscn", "game/shaders/water.gdshader"),
                ("prototype/src/Hud.tsx", "prototype/public/hud/frame.png"),
                ("prototype/src/Hud.tsx", "prototype/src/Bar.tsx"),
            ),
            expected_sidecars={
                "game/assets/hero_albedo.png": (
                    "game/assets/hero_albedo.png.import",
                    "game/assets/hero_albedo.png.uid",
                ),
            },
            expected_noise_dirs=(".godot", "prototype/dist"),
            signature_files=(
                "game/scenes/battle.tscn",
                "game/shaders/water.gdshader",
                "game/assets/sky_env.ktx2",
                "prototype/src/Hud.tsx",
            ),
            injected_defects=(
                "cross_stack_drift:game/assets/hero_albedo.png:prototype/public/hud/frame.png",
            ),
            required_workflows=("pack", "extract_preview", "interactive_stage", "safe_mutation", "check_judge"),
        ),
        RepoFixtureSpec(
            id="12_data_engineering_dbt_sql",
            title="Data Engineering dbt + SQL + SQLite + Weights Repository",
            category="data-engineering",
            files={
                "dbt_project.yml": "name: analytics_dw\nversion: '1.0'\nmodel-paths: ['models']\n",
                "models/staging/stg_orders.sql": "SELECT id, amount FROM {{ source('raw', 'orders') }}\n",
                "models/marts/fct_revenue.sql": "SELECT o.id, o.amount FROM {{ ref('stg_orders') }} o JOIN {{ ref('dim_customers') }} c ON o.id = c.id\n",
                "models/marts/dim_customers.sql": "SELECT id, region FROM {{ source('raw', 'customers') }}\n",
                "models/staging/schema.yml": "version: 2\nsources:\n  - name: raw\n    tables:\n      - name: orders\n",
                "seeds/country_codes.csv": "code,name\nTW,Taiwan\nUS,United States\n",
                "local/dev_sample.sqlite": "SQLite format 3\x00SAMPLE",
                "weights/tiny_embed.safetensors": '{"__metadata__":{"format":"pt"},"emb":{"dtype":"F16","shape":[64,64]}}',
                "docs/paper/methodology.typ": "= Revenue Attribution\nSee `models/marts/fct_revenue.sql`\n",
                "target/manifest.json": '{"nodes": {}}\n',
                "logs/dbt.log": "INFO run\n",
            },
            expected_refs=(
                ("models/marts/fct_revenue.sql", "models/staging/stg_orders.sql"),
                ("models/marts/fct_revenue.sql", "models/marts/dim_customers.sql"),
            ),
            expected_sidecars={},
            expected_noise_dirs=("target", "logs"),
            signature_files=(
                "models/marts/fct_revenue.sql",
                "local/dev_sample.sqlite",
                "weights/tiny_embed.safetensors",
                "docs/paper/methodology.typ",
            ),
            injected_defects=(
                "missing_model_test:models/marts/fct_revenue.sql:not_null",
                "untested_seed:seeds/country_codes.csv",
            ),
            required_workflows=("pack", "extract_preview", "interactive_stage", "safe_mutation", "check_judge"),
        ),
        RepoFixtureSpec(
            id="13_devops_gitops_k8s",
            title="DevOps GitOps Kubernetes + Kustomize + Helm + Certs Repository",
            category="devops-gitops",
            files={
                "clusters/prod/kustomization.yaml": "apiVersion: kustomize.config.k8s.io/v1beta1\nresources:\n  - ../../base/deployment.yaml\npatches:\n  - path: replicas-patch.yaml\n",
                "clusters/prod/replicas-patch.yaml": "apiVersion: apps/v1\nkind: Deployment\nspec:\n  replicas: 4\n",
                "base/deployment.yaml": "apiVersion: apps/v1\nkind: Deployment\nspec:\n  template:\n    spec:\n      containers:\n        - name: api\n          image: ghcr.io/acme/api:latest\n",
                "charts/gateway/Chart.yaml": "apiVersion: v2\nname: gateway\nversion: 1.2.0\n",
                "charts/gateway/values.yaml": "replicaCount: 2\n",
                "certs/ingress-public.crt": "-----BEGIN CERTIFICATE-----\nSAMPLE_PUBLIC_CERT_EXPIRING_SOON\n-----END CERTIFICATE-----\n",
                "diagrams/topology.drawio": '<mxfile><diagram name="Prod">k8s-prod</diagram></mxfile>\n',
                ".sops.yaml": "creation_rules:\n  - path_regex: '.*\\.enc\\.yaml$'\n",
                "clusters/prod/secret.enc.yaml": "sops:\n  version: 3.9.0\n",
                ".kube-cache/schema.json": "{}",
            },
            expected_refs=(
                ("clusters/prod/kustomization.yaml", "base/deployment.yaml"),
                ("clusters/prod/kustomization.yaml", "clusters/prod/replicas-patch.yaml"),
            ),
            expected_sidecars={},
            expected_noise_dirs=(".kube-cache",),
            signature_files=(
                "clusters/prod/kustomization.yaml",
                "certs/ingress-public.crt",
                "diagrams/topology.drawio",
                "base/deployment.yaml",
            ),
            injected_defects=(
                "k8s_mutable_image:base/deployment.yaml:latest",
                "cert_expiring_soon:certs/ingress-public.crt",
            ),
            required_workflows=("pack", "extract_preview", "interactive_stage", "safe_mutation", "check_judge"),
        ),
        RepoFixtureSpec(
            id="14_security_compliance_oss_sdk",
            title="Open-Source Library, SDK, Localization and SBOM Compliance Repository",
            category="oss-sdk-compliance",
            files={
                "Cargo.toml": '[package]\nname = "acme-sdk"\nversion = "2.1.0"\nlicense = "Apache-2.0"\n',
                "src/lib.rs": "pub fn connect() -> bool { true }\n",
                "examples/quickstart.rs": "fn main() { let _ = acme_sdk::connect(); }\n",
                "SECURITY.md": "# Security\nSBOM: [CycloneDX](sbom/acme-sdk.cdx.json)\n",
                "LICENSE": "Apache License 2.0\n",
                "CHANGELOG.md": "# Changelog\nSee [ADR 001](docs/adr/0001-semver.md)\n",
                "docs/adr/0001-semver.md": "# ADR 0001 SemVer Stability\nAPI surface in `src/lib.rs`\n",
                "sbom/acme-sdk.cdx.json": '{"bomFormat": "CycloneDX", "specVersion": "1.5", "components": [{"name": "serde", "license": "MIT"}, {"name": "mystery-lib", "license": "UNKNOWN"}]}\n',
                "l10n/messages_en.ftl": "hello = Hello\nerror-timeout = Timed out\n",
                "l10n/messages_zh_TW.ftl": "hello = 你好\n",
                "dist/acme_sdk.wasm": "\x00asm\x01\x00\x00\x00SAMPLE",
                "target/doc/index.html": "<html>doc</html>\n",
            },
            expected_refs=(
                ("SECURITY.md", "sbom/acme-sdk.cdx.json"),
                ("CHANGELOG.md", "docs/adr/0001-semver.md"),
                ("docs/adr/0001-semver.md", "src/lib.rs"),
            ),
            expected_sidecars={},
            expected_noise_dirs=("target",),
            signature_files=(
                "sbom/acme-sdk.cdx.json",
                "l10n/messages_zh_TW.ftl",
                "dist/acme_sdk.wasm",
                "Cargo.toml",
            ),
            injected_defects=(
                "sbom_unknown_license:sbom/acme-sdk.cdx.json:mystery-lib",
                "ftl_missing_key:l10n/messages_zh_TW.ftl:error-timeout",
            ),
            required_workflows=("pack", "extract_preview", "interactive_stage", "safe_mutation", "check_judge"),
        ),
    )


def materialize_extended_fixtures(base_dir: Path) -> dict[str, tuple[RepoFixtureSpec, Path]]:
    out: dict[str, tuple[RepoFixtureSpec, Path]] = {}
    for spec in extended_archetype_specs():
        repo_dir = base_dir / spec.id
        for rel, content in spec.files.items():
            full = repo_dir / rel
            full.parent.mkdir(parents=True, exist_ok=True)
            full.write_text(content, encoding="utf-8")
        out[spec.id] = (spec, repo_dir)
    return out


def _build_dbt_model_map(packs: list[LoadedPack], spec: RepoFixtureSpec) -> dict[str, str]:
    has_dbt = any(
        any(r.get("kind") in ("file_stem", "dbt_model_ref") for r in p.data.get("references", {}).get("resolvers", []) if isinstance(r, dict))
        for p in packs
    )
    if not has_dbt:
        return {}
    out: dict[str, str] = {}
    for rel in spec.files:
        if rel.endswith(".sql"):
            stem = posixpath.splitext(posixpath.basename(rel))[0]
            out[stem] = rel
    return out


def evaluate_logical_families(
    packs: list[LoadedPack],
    all_materialized: dict[str, tuple[RepoFixtureSpec, Path]],
) -> tuple[int, list[str]]:
    family_checks: dict[str, set[str]] = {
        "11_hybrid_fullstack_game": {"game/assets/hero_albedo.png", "game/assets/hero_normal.png", "game/assets/hero_roughness.png"},
        "08_mobile_crossplatform": {"ios/Runner/Assets.xcassets/AppIcon.appiconset/icon@2x.png", "ios/Runner/Assets.xcassets/AppIcon.appiconset/icon@3x.png"},
        "03_frontend_design_system": {"src/components/Button.tsx", "src/components/Button.stories.tsx"},
        "09_creative_3d_media": {"renders/shot_010.mp4", "captions/shot_010.srt"},
        "10_embedded_hardware_iot": {"hardware/controller.kicad_pro", "hardware/controller.kicad_sch", "hardware/controller.kicad_pcb"},
        "14_security_compliance_oss_sdk": {"l10n/messages_en.ftl", "l10n/messages_zh_TW.ftl"},
    }

    family_rules: list[dict[str, Any]] = []
    for p in packs:
        fams = p.data.get("families", [])
        if isinstance(fams, list):
            for f in fams:
                if isinstance(f, dict) and isinstance(f.get("id"), str) and isinstance(f.get("pattern"), str):
                    family_rules.append(f)

    matched_families: list[str] = []
    for repo_id, expected_members in family_checks.items():
        if repo_id not in all_materialized:
            continue
        spec, _ = all_materialized[repo_id]
        found = False
        for rule in family_rules:
            try:
                rx = re.compile(rule["pattern"])
            except re.error:
                continue
            groups: dict[str, set[str]] = {}
            for rel in spec.files:
                m = rx.search(rel)
                if m and m.lastindex:
                    gkey = m.group(1)
                    groups.setdefault(gkey, set()).add(rel)
            if any(expected_members.issubset(members) for members in groups.values()):
                found = True
                break
        if found:
            matched_families.append(repo_id)
    return len(matched_families), matched_families


def evaluate_extended_archetypes(
    repo_root: Path,
    ext_materialized: dict[str, tuple[RepoFixtureSpec, Path]],
    validated_plugins: list[Any],
) -> tuple[float, dict[str, Any]]:
    packs, _ = load_all_packs(repo_root)
    valid_packs = [p for p in packs if not p.errors]

    per_repo: dict[str, dict[str, Any]] = {}
    pack_total = 0.0
    workflow_total = 0.0
    hybrid_multi_pack_ok = False
    ext_covered = 0

    for repo_id, (spec, repo_dir) in ext_materialized.items():
        files = sorted(spec.files.keys())
        file_set = set(files)
        matched = [p for p in valid_packs if _pack_matches_repo(p, files)]
        if repo_id == "11_hybrid_fullstack_game" and len(matched) >= 2:
            hybrid_multi_pack_ok = True

        noise_dirs_cfg: set[str] = set()
        sidecar_templates: list[str] = []
        roots: list[dict[str, Any]] = []
        patterns: list[dict[str, Any]] = []
        extra_exts = {"md", "markdown", "mdx", "ts", "tsx", "js", "jsx", "mjs", "html", "css", "scss", "json", "toml", "yaml", "yml"}
        for p in matched:
            for d in p.data.get("scan", {}).get("noise_dirs", []):
                noise_dirs_cfg.add(d)
            for d in p.data.get("scan", {}).get("exclude", []):
                noise_dirs_cfg.add(d)
            for s in p.data.get("cleanup", {}).get("sidecars", []):
                sidecar_templates.append(s)
            refs = p.data.get("references", {})
            for e in refs.get("extensions", []):
                extra_exts.add(e.lower())
            for r in refs.get("roots", []):
                if isinstance(r, dict):
                    roots.append(r)
            for pat in refs.get("patterns", []):
                if isinstance(pat, dict):
                    patterns.append(pat)

        noise_recall = (
            sum(1 for nd in spec.expected_noise_dirs if nd in noise_dirs_cfg or posixpath.basename(nd) in noise_dirs_cfg) / len(spec.expected_noise_dirs)
            if spec.expected_noise_dirs else 1.0
        )
        if spec.expected_sidecars:
            sc_hits = 0
            sc_tot = 0
            for owner, exp_sc in spec.expected_sidecars.items():
                stem = posixpath.splitext(owner)[0]
                gen = {t.replace("{path}", owner).replace("{stem}", stem) for t in sidecar_templates}
                for sc in exp_sc:
                    sc_tot += 1
                    if sc in gen:
                        sc_hits += 1
            sidecar_recall = sc_hits / sc_tot if sc_tot else 1.0
        else:
            sidecar_recall = 1.0

        guid_map, ws_map, alias_map = _build_auxiliary_maps(matched, spec, repo_dir)
        dbt_map = _build_dbt_model_map(matched, spec)
        ws_map = {**ws_map, **dbt_map}

        for rel, content in spec.files.items():
            if posixpath.basename(rel) == "tsconfig.json" and "/" in rel:
                try:
                    cfg = json.loads(content)
                    base_p = posixpath.dirname(rel)
                    for k, vals in cfg.get("compilerOptions", {}).get("paths", {}).items():
                        if k.endswith("*") and isinstance(vals, list) and vals:
                            alias_map[k[:-1]] = posixpath.join(base_p, vals[0].rstrip("*"))
                except Exception:
                    pass

        found_edges: set[tuple[str, str]] = set()
        for rel in files:
            content = (repo_dir / rel).read_text(encoding="utf-8")
            ext = posixpath.splitext(rel)[1].lstrip(".").lower()
            raw_tokens = _extract_builtin_refs(rel, content)
            if ext in extra_exts:
                for pat in patterns:
                    pat_exts = pat.get("extensions")
                    if pat_exts is not None and ext not in {e.lower() for e in pat_exts}:
                        continue
                    for m in re.compile(pat["regex"]).finditer(content):
                        tok = next((g for g in m.groups() if g), None) if m.lastindex else m.group(0)
                        if tok:
                            raw_tokens.append(tok)
            for tok in raw_tokens:
                target = _resolve_token(rel, tok, roots, files, file_set, guid_map, ws_map, alias_map)
                if target and target != rel:
                    found_edges.add((rel, target))

        exp_set = set(spec.expected_refs)
        tp = len(exp_set & found_edges)
        ref_recall = tp / len(exp_set) if exp_set else 1.0
        ref_precision = tp / len(found_edges) if found_edges else (1.0 if not exp_set else 0.0)

        p_score = 0.0
        if matched:
            p_score += 0.35
            p_score += 0.30 * noise_recall
            p_score += 0.25 * sidecar_recall
            if ref_recall >= 0.66 and ref_precision >= 0.50:
                p_score += 0.60 * min(1.0, 0.7 * ref_recall + 0.3 * min(1.0, ref_precision / 0.75))
        pack_total += p_score

        repo_plugins = [vp for vp in validated_plugins if repo_id in vp.archetypes]
        has_ep = any(
            bool((vp.referenced_files_by_repo_point.get((repo_id, "extractor"), set()) | vp.referenced_files_by_repo_point.get((repo_id, "previewer"), set())) & set(spec.signature_files))
            for vp in repo_plugins
        )
        has_sp = any(
            bool(vp.referenced_files_by_repo_point.get((repo_id, "workbench"), set()) | vp.referenced_files_by_repo_point.get((repo_id, "panel"), set()))
            for vp in repo_plugins
        )
        has_mut = any(
            bool(vp.referenced_files_by_repo_point.get((repo_id, "file_action"), set()) | vp.referenced_files_by_repo_point.get((repo_id, "importer"), set()) | vp.referenced_files_by_repo_point.get((repo_id, "workbench"), set()))
            and bool(vp.mutation_methods_by_repo.get(repo_id))
            and vp.blueprint.get("routes_mutations_through_tx_engine") is True
            for vp in repo_plugins
        )
        has_chk = any(
            bool(vp.referenced_files_by_repo_point.get((repo_id, "check"), set()) | vp.referenced_files_by_repo_point.get((repo_id, "judge"), set()))
            for vp in repo_plugins
        )
        w_pts = (0.50 if has_ep else 0.0) + (0.50 if has_sp else 0.0) + (0.50 if has_mut else 0.0) + (0.50 if has_chk else 0.0)
        workflow_total += w_pts
        if p_score >= 1.20 and has_ep and has_sp and has_mut and has_chk:
            ext_covered += 1

        per_repo[repo_id] = {
            "matched_packs": [p.name for p in matched],
            "pack_score": round(p_score, 2),
            "ref_recall": round(ref_recall, 2),
            "ref_precision": round(ref_precision, 2),
            "workflow_score": round(w_pts, 2),
            "extract_preview": has_ep,
            "stage_panel": has_sp,
            "safe_mut": has_mut,
            "check_judge": has_chk,
        }

    hybrid_bonus = 1.0 if hybrid_multi_pack_ok else 0.0
    total = round(min(15.0, pack_total + workflow_total + hybrid_bonus), 2)
    return total, {
        "score": total,
        "pack_total": round(pack_total, 2),
        "workflow_total": round(workflow_total, 2),
        "hybrid_multi_pack_ok": hybrid_multi_pack_ok,
        "ext_archetypes_covered": ext_covered,
        "per_repo": per_repo,
    }
