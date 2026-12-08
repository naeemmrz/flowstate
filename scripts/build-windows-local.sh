#!/usr/bin/env bash
# Cross-compile the Windows NSIS installer from Linux (no CI). Run inside a Slurm allocation; needs
# `cargo xwin cache xwin`, nsis, and @tauri-apps/cli prepared on the login node first.
set -euo pipefail
cd "$(dirname "$0")/.."
source env.sh >/dev/null 2>&1; unset GH_CONFIG_DIR
export XWIN_CACHE_DIR=$PWD/.tools/xwin CARGO_NET_OFFLINE=true
export OMP_NUM_THREADS=${SLURM_CPUS_PER_TASK:-8} CARGO_BUILD_JOBS=${SLURM_CPUS_PER_TASK:-8}
pnpm run build:wasm
scripts/stage-samples.sh
cd apps/desktop/src-tauri
# `desktop` profile = release with panic = "unwind" (an engine panic fails one call, not the app);
# output: target/x86_64-pc-windows-msvc/desktop/ (bundle/nsis/ holds the installer)
../../../.tools/tauri-cli/node_modules/.bin/tauri build --runner cargo-xwin --target x86_64-pc-windows-msvc --bundles nsis \
  -- --profile desktop
