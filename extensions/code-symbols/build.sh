set -eu
src=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
node "$src/../../desktop/scripts/stage.mjs" --extension-only
