set -eu
src=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
target="$src/../../target"
cargo build --release --locked --manifest-path "$src/Cargo.toml" --target-dir "$target/code-symbols"
pkg="$target/extension-packages/code-symbols"
install -Dm755 "$target/code-symbols/release/code-symbols" "$pkg/bin/code-symbols"
install -m644 "$src/plugin.toml" "$pkg/plugin.toml"
install -m644 "$src/THIRD-PARTY-NOTICES.txt" "$pkg/THIRD-PARTY-NOTICES.txt"
printf '%s\n' "$pkg"
