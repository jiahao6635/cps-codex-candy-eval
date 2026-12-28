#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
TOOLCHAIN="${RUST_TOOLCHAIN:-1.99.1}"
TARGET="${1:-aarch64-apple-darwin}"
mkdir -p .build dist
STAGE="$(mktemp -d "$ROOT/.build/package.XXXXXXXX")"
trap 'rm -rf "$STAGE"' EXIT
case "${2:-stable}" in
  stable)
    RPC=9
    MANIFEST="$ROOT/plugin.json"
    ;;
  3.70.0-rc.3)
    RPC=7
    MANIFEST="$STAGE/plugin.json"
    # Keep the compatibility build distinct on the same CPS installation.
    python3 - "$STAGE" <<'PYTHON'
import json, shutil, sys
from pathlib import Path
stage = Path(sys.argv[1])
manifest = json.loads(Path("plugin.json").read_text())
version = manifest["version"]
manifest["version"] = version + "-rc.3"
manifest["engines"]["codex-proxy-rs"] = "=3.70.0-rc.3"
(stage / "plugin.json").write_text(json.dumps(manifest, ensure_ascii=False))
for name in manifest["resources"]:
    dest = stage / name
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(name, dest)
page = stage / "web/index.html"
text = page.read_text()
badge = f'v{version}</span>'
assert text.count(badge) == 1
page.write_text(text.replace(badge, f'v{manifest["version"]}</span>'))
PYTHON
    ;;
  *) echo "Unknown CPS version: $2" >&2; exit 2 ;;
esac
FEATURES=(--no-default-features --features "rpc-v$RPC")
(cd engine && go test -race ./... && go vet ./... && go build -trimpath -o ../.build/candy-engine .)
export CANDY_ENGINE_BINARY="$ROOT/.build/candy-engine"
cargo "+$TOOLCHAIN" fmt --manifest-path backend/Cargo.toml -- --check
cargo "+$TOOLCHAIN" clippy "${FEATURES[@]}" --locked --manifest-path backend/Cargo.toml --all-targets -- -D warnings
cargo "+$TOOLCHAIN" test "${FEATURES[@]}" --locked --manifest-path backend/Cargo.toml
case "$TARGET" in
  aarch64-apple-darwin)
    BUILD_TARGET="$TARGET"
    ;;
  x86_64-unknown-linux-gnu)
    BUILD_TARGET=x86_64-unknown-linux-musl
    (cd engine && GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o ../.build/candy-engine-linux .)
    export CANDY_ENGINE_BINARY="$ROOT/.build/candy-engine-linux"
    # The CPS package contract names the Linux OS/CPU; both executables are static Linux ELF.
    if [[ "$(uname -s)" == Darwin ]]; then
      RUST_SYSROOT="$(rustc "+$TOOLCHAIN" --print sysroot)"
      RUST_HOST="$(rustc "+$TOOLCHAIN" -vV | sed -n 's/^host: //p')"
      export CARGO_TARGET_X86_64_UNKNOWN_LINUX_MUSL_LINKER="$RUST_SYSROOT/lib/rustlib/$RUST_HOST/bin/rust-lld"
    fi
    ;;
  *) echo "Unsupported target: $TARGET" >&2; exit 2 ;;
esac
cargo "+$TOOLCHAIN" build --release "${FEATURES[@]}" --locked --manifest-path backend/Cargo.toml --target "$BUILD_TARGET"
"${CPR_PLUGIN_BIN:-cpr-plugin}" package --manifest "$MANIFEST" \
  --binary "$ROOT/backend/target/$BUILD_TARGET/release/cps-codex-candy-eval" \
  --target "$TARGET" --output-dir "$STAGE"
VERSION="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$MANIFEST")"
ARCHIVE="$STAGE/local.codex-candy-eval-$VERSION-$TARGET.tar.gz"
python3 scripts/package-check.py --protocol-version "$RPC" "$ARCHIVE"

# The CLI stamps its own RPC version on the archive. Check the shipped process
# against the SDK as well when the executable can run on this machine.
if [[ "$BUILD_TARGET" == "$(rustc "+$TOOLCHAIN" -vV | sed -n 's/^host: //p')" ]]; then
  NATIVE_DIR="$STAGE/native"
  mkdir "$NATIVE_DIR"
  tar -xzf "$ARCHIVE" -C "$NATIVE_DIR" bin/plugin
  CANDY_TEST_PLUGIN="$NATIVE_DIR/bin/plugin" CANDY_TEST_DIRECTORY="$NATIVE_DIR" \
    cargo "+$TOOLCHAIN" test "${FEATURES[@]}" --locked --manifest-path backend/Cargo.toml --test protocol
fi
mv "$ARCHIVE" "$ARCHIVE.sha256" "$ROOT/dist/"
