#!/usr/bin/env bash
# Build the browser version and zip it as flowstate-web-v<version>/ with the start scripts.
# Needs the wasm package (pnpm build:wasm) and cargo-xwin first. claude/ in the zip holds the
# bridge for Claude (Windows and Linux; build it from source on macOS). Output: dist-release/v<version>/flowstate-web-v<version>.zip
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION=$(node -p "require('./apps/desktop/src-tauri/tauri.conf.json').version")
NAME="flowstate-web-v$VERSION"
OUT="${OUT_DIR:-dist-release/v$VERSION}"
STAGE=$(mktemp -d "${TMPDIR:-/tmp}/flowstate-web.XXXXXX")
# relative asset paths, so the folder works wherever it is served from
VITE_BASE_PATH=./ pnpm --filter @flowstate/web exec vite build --outDir "$STAGE/$NAME" --emptyOutDir
cp apps/web/launch/README.txt apps/web/launch/start.bat apps/web/launch/start.sh apps/web/launch/start.command "$STAGE/$NAME/"
BRIDGE="$STAGE/$NAME/claude"
mkdir -p "$BRIDGE"
cp apps/web/launch/connect-claude.bat "$BRIDGE/"
XWIN_CACHE_DIR="${XWIN_CACHE_DIR:-$PWD/.tools/xwin}" \
  cargo xwin build --release -p flowstate-mcp --target x86_64-pc-windows-msvc
# without the build machine's folders in the program
cargo build --release -p flowstate-mcp --target-dir target/portable --config \
  "target.x86_64-unknown-linux-gnu.rustflags=['--remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=cargo','--remap-path-prefix=$PWD=flowstate']"
cp target/x86_64-pc-windows-msvc/release/flowstate-mcp.exe target/portable/release/flowstate-mcp "$BRIDGE/"
if grep -aqF -e "$HOME" -e "$PWD" "$BRIDGE"/*; then
  echo "the bridge contains paths of this computer" >&2
  exit 1
fi
mkdir -p "$OUT"
rm -f "$OUT/$NAME.zip"
(cd "$STAGE" && zip -qr "$OLDPWD/$OUT/$NAME.zip" "$NAME")
rm -rf "$STAGE"
echo "wrote $OUT/$NAME.zip"
