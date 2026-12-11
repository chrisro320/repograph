#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"
npm ci
npm run deb
printf 'Built: %s\n' "$SCRIPT_DIR"/dist/*.deb
