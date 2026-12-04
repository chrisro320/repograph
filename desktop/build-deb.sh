#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"

echo "==> 建置前端資源"
(cd "$REPO_ROOT/web" && npm ci && npm run build)

echo "==> 建置內嵌前端的 repograph"
cargo build --manifest-path "$REPO_ROOT/Cargo.toml" --target-dir "$REPO_ROOT/target" --locked --release -p repograph

echo "==> 打包 Repograph .deb"
cd "$SCRIPT_DIR"
npm ci
npm run deb
printf '完成：%s\n' "$SCRIPT_DIR"/dist/*.deb
