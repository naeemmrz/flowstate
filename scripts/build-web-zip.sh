#!/usr/bin/env bash
# Build the browser version and zip it as flowstate-web-v<version>/ with the start scripts.
# Needs the wasm package (pnpm build:wasm) first. Output: dist-release/v<version>/flowstate-web-v<version>.zip
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION=$(node -p "require('./apps/desktop/src-tauri/tauri.conf.json').version")
NAME="flowstate-web-v$VERSION"
OUT="dist-release/v$VERSION"
STAGE=$(mktemp -d "${TMPDIR:-/tmp}/flowstate-web.XXXXXX")
# relative asset paths, so the folder works wherever it is served from
VITE_BASE_PATH=./ pnpm --filter @flowstate/web exec vite build --outDir "$STAGE/$NAME" --emptyOutDir
cp apps/web/launch/README.txt apps/web/launch/start.bat apps/web/launch/start.sh apps/web/launch/start.command "$STAGE/$NAME/"
mkdir -p "$OUT"
rm -f "$OUT/$NAME.zip"
(cd "$STAGE" && zip -qr "$OLDPWD/$OUT/$NAME.zip" "$NAME")
rm -rf "$STAGE"
echo "wrote $OUT/$NAME.zip"
