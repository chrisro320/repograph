from dataclasses import dataclass, field
from pathlib import Path


@dataclass(frozen=True)
class RepoFixtureSpec:
    id: str
    title: str
    category: str
    files: dict[str, str]
    expected_refs: tuple[tuple[str, str], ...]
    expected_sidecars: dict[str, tuple[str, ...]]
    expected_noise_dirs: tuple[str, ...]
    signature_files: tuple[str, ...]
    injected_defects: tuple[str, ...]
    required_workflows: tuple[str, ...]


def archetype_specs() -> tuple[RepoFixtureSpec, ...]:
    return (
        RepoFixtureSpec(
            id="01_game_godot_3d",
            title="Godot 4 3D/2D Game Repository",
            category="game-engine",
            files={
                "project.godot": '[application]\nconfig/name="SampleGame"\nrun/main_scene="res://scenes/main.tscn"\n',
                "scenes/main.tscn": '[gd_scene format=3]\n[ext_resource type="Texture2D" path="res://assets/ui/portrait.png" id="1"]\n[ext_resource type="Texture2D" path="res://assets/ui/missing_icon.png" id="2"]\n',
                "scripts/hero.gd": 'extends Node3D\nconst MODEL = preload("res://assets/models/windmill.glb")\nconst BGM = preload("res://assets/audio/bgm.ogg")\n',
                "assets/ui/portrait.png": "PNG_FAKE_4096X4096_OVERSIZED_HUD",
                "assets/ui/portrait.png.import": "[remap]\nimporter=\"texture\"\n",
                "assets/ui/portrait.png.uid": "uid://hero_portrait_001\n",
                "assets/models/windmill.glb": "glTF_BINARY_SAMPLE",
                "assets/audio/bgm.ogg": "OggS_SAMPLE_STREAM",
                "docs/gdd/combat.md": "# Combat\nSee [main](../scenes/main.tscn)\n",
                ".godot/imported/portrait.ctex": "CTEX_CACHE",
                ".tasks/01-hud/TASK.md": "---\ntitle: HUD Pass\nstatus: active\n---\n",
            },
            expected_refs=(
                ("scenes/main.tscn", "assets/ui/portrait.png"),
                ("scripts/hero.gd", "assets/models/windmill.glb"),
                ("scripts/hero.gd", "assets/audio/bgm.ogg"),
            ),
            expected_sidecars={
                "assets/ui/portrait.png": (
                    "assets/ui/portrait.png.import",
                    "assets/ui/portrait.png.uid",
                ),
            },
            expected_noise_dirs=(".godot",),
            signature_files=(
                "scenes/main.tscn",
                "assets/models/windmill.glb",
                "assets/ui/portrait.png",
                "assets/audio/bgm.ogg",
            ),
            injected_defects=(
                "broken_ref:scenes/main.tscn:res://assets/ui/missing_icon.png",
                "oversized_texture:assets/ui/portrait.png",
            ),
            required_workflows=("pack", "extract_preview", "interactive_stage", "safe_mutation", "check_judge"),
        ),
        RepoFixtureSpec(
            id="02_game_unity_mobile",
            title="Unity Mobile Game Repository",
            category="game-engine",
            files={
                "ProjectSettings/ProjectVersion.txt": "m_EditorVersion: 2022.3.42f1\n",
                "Packages/manifest.json": '{"dependencies": {"com.unity.ugui": "1.0.0"}}\n',
                "Assets/Scenes/Main.unity": "%YAML 1.1\nPrefabInstance:\n  m_SourcePrefab: {fileID: 100100000, guid: b2c3d4e5f60718293a4b5c6d7e8f9011, type: 3}\n",
                "Assets/Prefabs/Hero.prefab": "%YAML 1.1\nSpriteRenderer:\n  m_Sprite: {fileID: 21300000, guid: a1b2c3d4e5f60718293a4b5c6d7e8f90, type: 3}\n",
                "Assets/Prefabs/Hero.prefab.meta": "fileFormatVersion: 2\nguid: b2c3d4e5f60718293a4b5c6d7e8f9011\n",
                "Assets/Art/hero_icon.png": "PNG_UNITY_ICON",
                "Assets/Art/hero_icon.png.meta": "fileFormatVersion: 2\nguid: a1b2c3d4e5f60718293a4b5c6d7e8f90\n",
                "Assets/Art/deleted.png.meta": "fileFormatVersion: 2\nguid: deadbeefdeadbeefdeadbeefdeadbeef\n",
                "Assets/Scripts/Hero.cs": 'using UnityEngine;\npublic class Hero { string path = "Assets/Localization/strings.csv"; }\n',
                "Assets/Localization/strings.csv": "key,en,zh-TW\nbtn_play,Play,開始\nbtn_quit,Quit,\n",
                "Library/ArtifactDB": "SQLITE_CACHE",
                "Temp/build.log": "BUILD_TEMP",
            },
            expected_refs=(
                ("Assets/Scenes/Main.unity", "Assets/Prefabs/Hero.prefab"),
                ("Assets/Prefabs/Hero.prefab", "Assets/Art/hero_icon.png"),
                ("Assets/Scripts/Hero.cs", "Assets/Localization/strings.csv"),
            ),
            expected_sidecars={
                "Assets/Art/hero_icon.png": ("Assets/Art/hero_icon.png.meta",),
                "Assets/Prefabs/Hero.prefab": ("Assets/Prefabs/Hero.prefab.meta",),
            },
            expected_noise_dirs=("Library", "Temp"),
            signature_files=(
                "Assets/Scenes/Main.unity",
                "Assets/Prefabs/Hero.prefab",
                "Assets/Localization/strings.csv",
            ),
            injected_defects=(
                "orphan_sidecar:Assets/Art/deleted.png.meta",
                "missing_l10n:Assets/Localization/strings.csv:btn_quit:zh-TW",
            ),
            required_workflows=("pack", "extract_preview", "interactive_stage", "safe_mutation", "check_judge"),
        ),
        RepoFixtureSpec(
            id="03_frontend_design_system",
            title="Frontend Web App and Design System Repository",
            category="frontend-web",
            files={
                "package.json": '{"name": "ui-kit", "private": true, "dependencies": {"react": "19.0.0"}}\n',
                "tsconfig.json": '{"compilerOptions": {"baseUrl": ".", "paths": {"@/*": ["src/*"]}}}\n',
                "tokens/design-tokens.json": '{"color": {"surface": {"$value": "#ffffff"}, "muted": {"$value": "#cccccc"}, "unusedAccent": {"$value": "#ff00ff"}}}\n',
                "src/components/Button.tsx": 'export function Button() { return <img src="/icons/logo.svg" />; }\n',
                "src/components/Button.stories.tsx": 'import { Button } from "@/components/Button";\nexport default { component: Button };\n',
                "src/styles/theme.css": '@font-face { font-family: "Inter"; src: url("/fonts/Inter.woff2"); }\n',
                "public/icons/logo.svg": '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24"/></svg>\n',
                "public/fonts/Inter.woff2": "WOFF2_FONT_SAMPLE",
                "docs/components/button.mdx": "# Button\nTokens: `tokens/design-tokens.json`\n",
                ".storybook/main.ts": 'export default { stories: ["../src/**/*.stories.tsx"] };\n',
                ".next/cache/chunk.js": "NEXT_CACHE",
                "snapshots/button-light.png": "PNG_SNAPSHOT",
            },
            expected_refs=(
                ("src/components/Button.tsx", "public/icons/logo.svg"),
                ("src/styles/theme.css", "public/fonts/Inter.woff2"),
                ("src/components/Button.stories.tsx", "src/components/Button.tsx"),
            ),
            expected_sidecars={},
            expected_noise_dirs=(".next",),
            signature_files=(
                "src/components/Button.stories.tsx",
                "tokens/design-tokens.json",
                "public/fonts/Inter.woff2",
                "public/icons/logo.svg",
            ),
            injected_defects=(
                "contrast_fail:tokens/design-tokens.json:color.muted",
                "unused_token:tokens/design-tokens.json:color.unusedAccent",
            ),
            required_workflows=("pack", "extract_preview", "interactive_stage", "safe_mutation", "check_judge"),
        ),
        RepoFixtureSpec(
            id="04_backend_microservices",
            title="Backend Microservices and IaC Repository",
            category="backend-service",
            files={
                "go.mod": "module example.com/orders\ngo 1.23\n",
                "api/openapi.yaml": 'openapi: "3.1.0"\npaths:\n  /users:\n    get:\n      responses:\n        "200":\n          content:\n            application/json:\n              schema:\n                $ref: "./schemas/user.yaml"\n',
                "api/schemas/user.yaml": "type: object\nproperties:\n  id:\n    type: string\n",
                "proto/orders.proto": 'syntax = "proto3";\nimport "proto/common.proto";\nmessage Order { string id = 1; }\n',
                "proto/common.proto": 'syntax = "proto3";\nmessage Money { int64 units = 1; }\n',
                "migrations/001_init.sql": "CREATE TABLE orders (id UUID PRIMARY KEY, amount BIGINT NOT NULL);\n",
                "deploy/helm/values.yaml": "replicaCount: 2\nimage:\n  tag: latest\n",
                "infra/main.tf": 'module "db" {\n  source = "./modules/postgres"\n}\n',
                "infra/modules/postgres/main.tf": 'resource "null_resource" "db" {}\n',
                "Dockerfile": "FROM golang:1.23-alpine\nCOPY . /src\n",
                "docs/adr/0001-event-bus.md": "# ADR 0001\nContract: [OpenAPI](../../api/openapi.yaml)\n",
                "vendor/pkg/lib.go": "package lib\n",
                ".terraform/providers/lock": "TF_CACHE",
            },
            expected_refs=(
                ("api/openapi.yaml", "api/schemas/user.yaml"),
                ("proto/orders.proto", "proto/common.proto"),
                ("infra/main.tf", "infra/modules/postgres/main.tf"),
            ),
            expected_sidecars={},
            expected_noise_dirs=("vendor", ".terraform"),
            signature_files=(
                "api/openapi.yaml",
                "proto/orders.proto",
                "migrations/001_init.sql",
                "infra/main.tf",
            ),
            injected_defects=(
                "unpinned_image_tag:deploy/helm/values.yaml:latest",
                "missing_error_response:api/openapi.yaml:/users",
            ),
            required_workflows=("pack", "extract_preview", "interactive_stage", "safe_mutation", "check_judge"),
        ),
        RepoFixtureSpec(
            id="05_polyglot_monorepo",
            title="Polyglot Multi-Package Monorepo",
            category="monorepo",
            files={
                "pnpm-workspace.yaml": "packages:\n  - 'packages/*'\n  - 'apps/*'\n",
                "Cargo.toml": '[workspace]\nmembers = ["crates/engine"]\n',
                "turbo.json": '{"tasks": {"build": {"dependsOn": ["^build"]}}}\n',
                "packages/ui/package.json": '{"name": "@acme/ui", "main": "src/Card.tsx"}\n',
                "packages/ui/src/Card.tsx": "export const Card = () => null;\n",
                "apps/web/package.json": '{"name": "@acme/web", "dependencies": {"@acme/ui": "workspace:*"}}\n',
                "apps/web/src/App.tsx": 'import { Card } from "@acme/ui";\nexport const App = () => Card();\n',
                "crates/engine/Cargo.toml": '[package]\nname = "engine"\nversion = "0.1.0"\n',
                "crates/engine/src/lib.rs": "pub fn run() {}\n",
                "services/worker/pyproject.toml": '[project]\nname = "worker"\n',
                "docs/rfc/004-plugin-bus.md": "# RFC 004\nEngine: `crates/engine/src/lib.rs`\n",
                ".turbo/cache/run.json": "{}",
            },
            expected_refs=(
                ("apps/web/package.json", "packages/ui/package.json"),
                ("Cargo.toml", "crates/engine/Cargo.toml"),
                ("docs/rfc/004-plugin-bus.md", "crates/engine/src/lib.rs"),
            ),
            expected_sidecars={},
            expected_noise_dirs=(".turbo",),
            signature_files=(
                "pnpm-workspace.yaml",
                "Cargo.toml",
                "apps/web/package.json",
                "docs/rfc/004-plugin-bus.md",
            ),
            injected_defects=(
                "boundary_violation:apps/web/src/App.tsx:packages/ui",
                "missing_codeowner:services/worker/pyproject.toml",
            ),
            required_workflows=("pack", "extract_preview", "interactive_stage", "safe_mutation", "check_judge"),
        ),
        RepoFixtureSpec(
            id="06_ai_ml_research",
            title="AI / ML Research and Evaluation Repository",
            category="ai-ml-data",
            files={
                "pyproject.toml": '[project]\nname = "ml-evals"\ndependencies = ["torch", "pandas"]\n',
                "notebooks/eval_analysis.ipynb": '{"cells": [{"cell_type": "code", "source": ["df = read(\\"datasets/benchmark.parquet\\")"], "outputs": [{"output_type": "stream", "text": ["sk-test-leaked"]}]}], "nbformat": 4}\n',
                "datasets/benchmark.parquet": "PAR1_SAMPLE_DATASET",
                "datasets/samples.jsonl": '{"id": 1, "label": "positive"}\n',
                "prompts/classifier.j2": "Classify {{ text }} into {{ labels }}\n",
                "configs/train.yaml": 'dataset: "datasets/benchmark.parquet"\nprompt_template: "prompts/classifier.j2"\n',
                "evals/report.json": '{"accuracy": 0.91, "f1": 0.89}\n',
                "docs/model-card.md": "# Model Card\nResults: [report](../evals/report.json)\n",
                "artifacts/loss_curve.png": "PNG_LOSS_CURVE",
                "notebooks/.ipynb_checkpoints/eval_analysis-checkpoint.ipynb": "{}",
                ".venv/pyvenv.cfg": "home = /usr/bin\n",
                "src/eval_metrics.py": "def normalize_scores(values):\n    total = sum(values)\n    return [value / total for value in values] if total else []\n",
            },
            expected_refs=(
                ("configs/train.yaml", "datasets/benchmark.parquet"),
                ("configs/train.yaml", "prompts/classifier.j2"),
                ("docs/model-card.md", "evals/report.json"),
            ),
            expected_sidecars={},
            expected_noise_dirs=(".ipynb_checkpoints", ".venv"),
            signature_files=(
                "notebooks/eval_analysis.ipynb",
                "datasets/benchmark.parquet",
                "prompts/classifier.j2",
                "evals/report.json",
            ),
            injected_defects=(
                "unstripped_notebook_output:notebooks/eval_analysis.ipynb",
                "secret_pattern_in_notebook:notebooks/eval_analysis.ipynb",
            ),
            required_workflows=("pack", "extract_preview", "interactive_stage", "safe_mutation", "check_judge"),
        ),
        RepoFixtureSpec(
            id="07_docs_knowledge_ops",
            title="Documentation, Reports and Knowledge Base Repository",
            category="docs-knowledge",
            files={
                "mkdocs.yml": "site_name: Ops Knowledge\nnav:\n  - Overview: docs/architecture/overview.md\n",
                "docs/architecture/overview.md": "# Overview\nDiagram: ![sys](../diagrams/system.excalidraw)\nAudit: [PDF](../specs/security-audit.pdf)\nBroken: [missing](../specs/gone.md)\n",
                "docs/diagrams/system.excalidraw": '{"type": "excalidraw", "version": 2, "elements": [{"type": "rectangle", "id": "box1"}]}\n',
                "docs/reports/q4-metrics.xlsx": "PK_XLSX_SAMPLE",
                "docs/reports/q4-summary.csv": "quarter,revenue,cost\nQ4,1200,800\n",
                "docs/specs/security-audit.pdf": "%PDF-1.7\nSAMPLE_AUDIT_TEXT\n",
                "docs/decks/roadmap.pptx": "PK_PPTX_SAMPLE",
                "docs/archive/v1-spec.md": "# V1 Spec (Archived)\n",
                "site/index.html": "<html>built</html>\n",
            },
            expected_refs=(
                ("mkdocs.yml", "docs/architecture/overview.md"),
                ("docs/architecture/overview.md", "docs/diagrams/system.excalidraw"),
                ("docs/architecture/overview.md", "docs/specs/security-audit.pdf"),
            ),
            expected_sidecars={},
            expected_noise_dirs=("site",),
            signature_files=(
                "docs/specs/security-audit.pdf",
                "docs/reports/q4-metrics.xlsx",
                "docs/diagrams/system.excalidraw",
                "docs/decks/roadmap.pptx",
            ),
            injected_defects=(
                "broken_doc_link:docs/architecture/overview.md:docs/specs/gone.md",
                "unindexed_binary_doc:docs/specs/security-audit.pdf",
            ),
            required_workflows=("pack", "extract_preview", "interactive_stage", "safe_mutation", "check_judge"),
        ),
        RepoFixtureSpec(
            id="08_mobile_crossplatform",
            title="Mobile Cross-Platform App Repository",
            category="mobile-app",
            files={
                "pubspec.yaml": "name: shopper_app\nflutter:\n  assets:\n    - assets/anim/splash.json\n",
                "ios/Runner/Assets.xcassets/AppIcon.appiconset/Contents.json": '{"images": [{"filename": "icon@2x.png", "scale": "2x"}, {"filename": "icon@3x.png", "scale": "3x"}]}\n',
                "ios/Runner/Assets.xcassets/AppIcon.appiconset/icon@2x.png": "PNG_ICON_2X",
                "ios/Runner/Assets.xcassets/AppIcon.appiconset/icon@3x.png": "PNG_ICON_3X",
                "android/app/src/main/res/drawable-xhdpi/ic_launcher.png": "PNG_ANDROID_XHDPI",
                "l10n/app_en.arb": '{"@@locale": "en", "appTitle": "Shopper", "checkout": "Checkout"}\n',
                "l10n/app_zh_TW.arb": '{"@@locale": "zh_TW", "appTitle": "購物"}\n',
                "assets/anim/splash.json": '{"v": "5.7.4", "fr": 60, "w": 512, "h": 512, "layers": []}\n',
                "lib/main.dart": "void main() {}\n",
                ".dart_tool/package_config.json": "{}\n",
                "build/app.apk": "APK_OUT",
            },
            expected_refs=(
                ("pubspec.yaml", "assets/anim/splash.json"),
                (
                    "ios/Runner/Assets.xcassets/AppIcon.appiconset/Contents.json",
                    "ios/Runner/Assets.xcassets/AppIcon.appiconset/icon@2x.png",
                ),
                (
                    "ios/Runner/Assets.xcassets/AppIcon.appiconset/Contents.json",
                    "ios/Runner/Assets.xcassets/AppIcon.appiconset/icon@3x.png",
                ),
            ),
            expected_sidecars={},
            expected_noise_dirs=(".dart_tool", "build"),
            signature_files=(
                "ios/Runner/Assets.xcassets/AppIcon.appiconset/Contents.json",
                "l10n/app_zh_TW.arb",
                "assets/anim/splash.json",
                "lib/main.dart",
            ),
            injected_defects=(
                "l10n_missing_key:l10n/app_zh_TW.arb:checkout",
                "missing_density_variant:ios/Runner/Assets.xcassets/AppIcon.appiconset/Contents.json:1x",
            ),
            required_workflows=("pack", "extract_preview", "interactive_stage", "safe_mutation", "check_judge"),
        ),
        RepoFixtureSpec(
            id="09_creative_3d_media",
            title="Creative 3D, Audio and Video Production Repository",
            category="creative-media",
            files={
                "studio.project.json": '{"project": "Trailer", "scene": "scenes/hero_turntable.blend", "shots": "sheets/shot_list.csv"}\n',
                "scenes/hero_turntable.blend": "BLENDER_v402",
                "scenes/hero_turntable.blend1": "BLENDER_BACKUP",
                "textures/armor_albedo.psd": "8BPS_SAMPLE",
                "textures/env_studio.exr": "EXR_HDRI_SAMPLE",
                "audio/theme_master.wav": "RIFF_WAVE_SAMPLE",
                "renders/shot_010.mp4": "MP4_RENDER_SAMPLE",
                "captions/shot_010.srt": "1\n00:00:00,000 --> 00:00:02,000\nIntro\n",
                "sheets/shot_list.csv": "shot,render,caption\n010,renders/shot_010.mp4,captions/shot_010.srt\n",
                "docs/brand-guide.md": "# Brand Guide\n",
                "cache/proxies/shot_010_proxy.mp4": "PROXY_CACHE",
            },
            expected_refs=(
                ("studio.project.json", "scenes/hero_turntable.blend"),
                ("sheets/shot_list.csv", "renders/shot_010.mp4"),
                ("sheets/shot_list.csv", "captions/shot_010.srt"),
            ),
            expected_sidecars={
                "scenes/hero_turntable.blend": ("scenes/hero_turntable.blend1",),
            },
            expected_noise_dirs=("cache/proxies",),
            signature_files=(
                "scenes/hero_turntable.blend",
                "textures/armor_albedo.psd",
                "audio/theme_master.wav",
                "renders/shot_010.mp4",
            ),
            injected_defects=(
                "missing_color_profile:textures/env_studio.exr",
                "loudness_clipping:audio/theme_master.wav",
            ),
            required_workflows=("pack", "extract_preview", "interactive_stage", "safe_mutation", "check_judge"),
        ),
        RepoFixtureSpec(
            id="10_embedded_hardware_iot",
            title="Embedded Firmware and KiCad Hardware Repository",
            category="hardware-embedded",
            files={
                "hardware/controller.kicad_pro": '{"board": {"file": "hardware/controller.kicad_pcb"}, "schematic": "hardware/controller.kicad_sch"}\n',
                "hardware/controller.kicad_sch": '(kicad_sch (version 20231120) (property "Datasheet" "docs/datasheets/mcu_stm32.pdf"))\n',
                "hardware/controller.kicad_pcb": "(kicad_pcb (version 20240108) (layers (0 F.Cu signal)))\n",
                "hardware/controller.kicad_prl": '{"board": {"visible_layers": "00000001"}}\n',
                "hardware/bom.csv": "ref,part,datasheet\nU1,STM32F4,docs/datasheets/mcu_stm32.pdf\nR1,10K_0603,\n",
                "hardware/gerbers/top.gbr": "G04 GERBER SAMPLE*\n",
                "docs/datasheets/mcu_stm32.pdf": "%PDF-1.7\nSTM32F4_DATASHEET\n",
                "docs/pinout.svg": '<svg xmlns="http://www.w3.org/2000/svg"><text>PA0</text></svg>\n',
                "firmware/Cargo.toml": '[package]\nname = "controller-fw"\nversion = "0.1.0"\n',
                "firmware/src/main.rs": "fn main() {}\n",
                "firmware/memory.x": "MEMORY { FLASH : ORIGIN = 0x08000000, LENGTH = 512K }\n",
                "hardware/fp-info-cache": "KICAD_CACHE",
            },
            expected_refs=(
                ("hardware/controller.kicad_pro", "hardware/controller.kicad_pcb"),
                ("hardware/controller.kicad_sch", "docs/datasheets/mcu_stm32.pdf"),
                ("hardware/bom.csv", "docs/datasheets/mcu_stm32.pdf"),
            ),
            expected_sidecars={
                "hardware/controller.kicad_pro": ("hardware/controller.kicad_prl",),
            },
            expected_noise_dirs=("hardware/gerbers",),
            signature_files=(
                "hardware/controller.kicad_pcb",
                "hardware/controller.kicad_sch",
                "hardware/bom.csv",
                "docs/datasheets/mcu_stm32.pdf",
            ),
            injected_defects=(
                "bom_missing_datasheet:hardware/bom.csv:R1",
                "drc_clearance_warning:hardware/controller.kicad_pcb",
            ),
            required_workflows=("pack", "extract_preview", "interactive_stage", "safe_mutation", "check_judge"),
        ),
    )


def materialize_fixtures(base_dir: Path) -> dict[str, tuple[RepoFixtureSpec, Path]]:
    out: dict[str, tuple[RepoFixtureSpec, Path]] = {}
    for spec in archetype_specs():
        repo_dir = base_dir / spec.id
        for rel, content in spec.files.items():
            full = repo_dir / rel
            full.parent.mkdir(parents=True, exist_ok=True)
            full.write_text(content, encoding="utf-8")
        out[spec.id] = (spec, repo_dir)
    return out
