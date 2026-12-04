#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"

REQUIRED_PKGS=(
  webkit2gtk-4.1
  gtk+-3.0
  librsvg-2.0
  ayatana-appindicator3-0.1
)

MISSING=()
for pkg in "${REQUIRED_PKGS[@]}"; do
  if ! pkg-config --exists "$pkg" 2>/dev/null; then
    MISSING+=("$pkg")
  fi
done

if (( ${#MISSING[@]} > 0 )); then
  echo "缺少建置 Tauri 2 Ubuntu .deb 所需的開發標頭（pkg-config: ${MISSING[*]}）。" >&2
  echo "請先執行以下指令安裝系統開發套件（只需安裝一次）：" >&2
  echo "  sudo apt-get update && sudo apt-get install -y libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libayatana-appindicator3-dev" >&2
  exit 1
fi

echo "==> 1/3 建置前端資源（web/dist）"
(cd "$REPO_ROOT/web" && npm run build)

echo "==> 2/3 執行桌面核心測試（repograph-desktop-core）"
(cd "$SCRIPT_DIR" && cargo test -p repograph-desktop-core)

echo "==> 3/3 打包 Ubuntu .deb"
cd "$SCRIPT_DIR/src-tauri"
if command -v cargo-tauri >/dev/null 2>&1; then
  cargo tauri build --bundles deb
elif command -v tauri >/dev/null 2>&1; then
  tauri build --bundles deb
else
  echo "未找到 cargo-tauri，改用 npx @tauri-apps/cli@^2 建置…" >&2
  npx --yes @tauri-apps/cli@^2 build --bundles deb
fi

echo "==> 完成！.deb 產出位置："
ls -lh "$SCRIPT_DIR/target/release/bundle/deb/"*.deb
