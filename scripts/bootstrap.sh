#!/usr/bin/env bash
# Idempotent project-local toolchain bootstrap for FlowState (Linux).
# Run on the LOGIN node (needs internet). Steps that compile (cargo install)
# are skipped unless --with-cargo-tools is passed; run that part inside a
# Slurm allocation:  salloc -p short -J dev ... ; srun --overlap --jobid $SLURM_JOBID --pty bash
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$HERE/env.sh"

WITH_CARGO_TOOLS=0
for a in "$@"; do case "$a" in --with-cargo-tools) WITH_CARGO_TOOLS=1;; esac; done

log() { printf '\n==> %s\n' "$*"; }

# 1. Conda env: node, pnpm, gh, git-lfs, python for golden generation
if [ ! -x "$FS_TOOLS/conda/bin/node" ]; then
  log "creating conda env at $FS_TOOLS/conda"
  mamba create -y -p "$FS_TOOLS/conda" -c conda-forge --override-channels \
    "nodejs=24" pnpm gh git-lfs "python=3.12" pip
else
  log "conda env present: $("$FS_TOOLS/conda/bin/node" --version)"
fi
export PATH="$FS_TOOLS/conda/bin:$PATH"

if ! "$FS_TOOLS/conda/bin/python" -c "import flowkit" 2>/dev/null; then
  log "installing python cytometry reference libs (for golden fixtures)"
  "$FS_TOOLS/conda/bin/python" -m pip install --quiet flowkit fcsparser flowutils pyarrow pandas numpy
fi

# 2. rustup, project-local
if [ ! -x "$CARGO_HOME/bin/rustup" ]; then
  log "installing rustup into $RUSTUP_HOME"
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | \
    sh -s -- -y --no-modify-path --default-toolchain none --profile minimal
fi
export PATH="$CARGO_HOME/bin:$PATH"
log "installing toolchain from rust-toolchain.toml"
( cd "$HERE" && rustup show active-toolchain >/dev/null 2>&1 || rustup toolchain install )
( cd "$HERE" && rustup component add clippy rustfmt rust-src >/dev/null )
( cd "$HERE" && rustup target add wasm32-unknown-unknown >/dev/null )
log "rust: $(cd "$HERE" && rustc --version)"

# 3. Cargo tools (compile; do this inside Slurm)
if [ "$WITH_CARGO_TOOLS" = 1 ]; then
  log "installing cargo tools (compiles; run inside a Slurm allocation)"
  export RAYON_NUM_THREADS CARGO_BUILD_JOBS="${SLURM_CPUS_PER_TASK:-2}"
  cargo install --locked wasm-pack cargo-nextest cargo-sweep
  # wasm-bindgen-cli must match the wasm-bindgen version in Cargo.lock
  WB_VER="$(cd "$HERE" && grep -A1 'name = "wasm-bindgen"' Cargo.lock 2>/dev/null | grep version | head -1 | sed 's/.*"\(.*\)".*/\1/' || true)"
  if [ -n "$WB_VER" ]; then cargo install --locked "wasm-bindgen-cli@$WB_VER"; fi
else
  log "skipping cargo tools (pass --with-cargo-tools inside a Slurm job)"
fi

# 4. pnpm
pnpm config set store-dir "$FS_TOOLS/pnpm-store" >/dev/null
if [ -f "$HERE/pnpm-lock.yaml" ]; then
  log "pnpm install"
  ( cd "$HERE" && pnpm install --frozen-lockfile )
elif [ -f "$HERE/package.json" ]; then
  log "pnpm install (no lockfile yet)"
  ( cd "$HERE" && pnpm install )
fi

# 5. git identity (repo-local)
if [ -d "$HERE/.git" ]; then
  ( cd "$HERE" && git config user.name  >/dev/null || git config user.name  "Naeem Abdulghafoor" )
  ( cd "$HERE" && git config user.email >/dev/null || git config user.email "82546506+naeemmrz@users.noreply.github.com" )
fi

log "bootstrap complete"
