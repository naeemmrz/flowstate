# FlowState development environment (Linux).
# Usage:  source env.sh      (never execute it)
# Everything (toolchains, caches, build outputs) lives under the project
# directory so nothing touches the small $HOME quota.

export FLOWSTATE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export FS_TOOLS="$FLOWSTATE_ROOT/.tools"
mkdir -p "$FS_TOOLS"/{tmp,npm-cache,pnpm,pnpm-store,pw-browsers,mpl,xdg-cache,conda-pkgs,pip-cache,gh}

# Conda (login node has Lmod; laptops may not)
if command -v module >/dev/null 2>&1; then
  module purge >/dev/null 2>&1
  module load Miniforge3/24.11.3-0 >/dev/null 2>&1
fi
export CONDA_PKGS_DIRS="$FS_TOOLS/conda-pkgs"
if [ -d "$FS_TOOLS/conda" ]; then
  # Direct PATH prefixing is more robust than `conda activate` in non-interactive shells.
  export PATH="$FS_TOOLS/conda/bin:$PATH"
  export CONDA_PREFIX="$FS_TOOLS/conda"
fi

# Rust (rustup installed project-locally)
export RUSTUP_HOME="$FS_TOOLS/rustup"
export CARGO_HOME="$FS_TOOLS/cargo"
export CARGO_TARGET_DIR="$FLOWSTATE_ROOT/target"
export CARGO_INCREMENTAL=0
export PATH="$CARGO_HOME/bin:$PATH"

# Node / pnpm / Playwright
export npm_config_cache="$FS_TOOLS/npm-cache"
export PNPM_HOME="$FS_TOOLS/pnpm"
export PATH="$PNPM_HOME:$PATH"
export PLAYWRIGHT_BROWSERS_PATH="$FS_TOOLS/pw-browsers"

# Python / misc caches
export PIP_CACHE_DIR="$FS_TOOLS/pip-cache"
export MPLCONFIGDIR="$FS_TOOLS/mpl"
export XDG_CACHE_HOME="$FS_TOOLS/xdg-cache"
export TMPDIR="$FS_TOOLS/tmp"
export GH_CONFIG_DIR="$FS_TOOLS/gh"

# Threads: pin to the Slurm allocation; stay polite on the login node.
export RAYON_NUM_THREADS="${SLURM_CPUS_PER_TASK:-2}"
export OMP_NUM_THREADS="$RAYON_NUM_THREADS"
export MKL_NUM_THREADS="$RAYON_NUM_THREADS"
export OPENBLAS_NUM_THREADS="$RAYON_NUM_THREADS"
export NUMEXPR_NUM_THREADS="$RAYON_NUM_THREADS"

# Compute nodes have no internet.
if [ -n "${SLURM_JOB_ID:-}" ]; then
  export CARGO_NET_OFFLINE=true
fi

# RHEL 8 ships glibc 2.28; Biome's glibc binary needs 2.29+, so use the musl build locally.
_biome_musl="$(ls -d "$FLOWSTATE_ROOT"/node_modules/.pnpm/@biomejs+cli-linux-x64-musl@*/node_modules/@biomejs/cli-linux-x64-musl/biome 2>/dev/null | head -1)"
if [ -n "$_biome_musl" ]; then export BIOME_BINARY="$_biome_musl"; fi
unset _biome_musl
