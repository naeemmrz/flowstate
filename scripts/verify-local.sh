#!/usr/bin/env bash
# The checks run before a release: Rust fmt/clippy/tests, web lint/typecheck/unit tests/build. Takes several cores for a few minutes.
set -euo pipefail
cd "$(dirname "$0")/.."
source env.sh >/dev/null 2>&1; unset GH_CONFIG_DIR
export CARGO_NET_OFFLINE=true RAYON_NUM_THREADS=${SLURM_CPUS_PER_TASK:-8}
cargo fmt --all --check
cargo clippy --workspace --exclude flowstate-desktop --all-targets -- -D warnings
cargo nextest run --workspace --exclude flowstate-desktop
pnpm run build:wasm
pnpm exec biome check packages apps
pnpm exec tsc -b
pnpm --filter "./packages/**" --filter "!@flowstate/e2e" -r --if-present test
cargo build --release -p flowstate-mcp   # used by packages/e2e/tests/claude.spec.ts
scripts/stage-samples.sh
pnpm --filter @flowstate/web build
