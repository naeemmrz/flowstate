# Changelog

## Unreleased (M0 bootstrap)

- Monorepo: Cargo workspace (`fcs`, `frame`, `transform`, `core`, `wasm`, Tauri app) and pnpm workspace (`engine`, `state`, `schemas`, `ui`, `plot-engine`, `e2e`, `web`).
- FCS HEADER + TEXT parser with escaped-delimiter handling; `EventFrame` and `Bitset`; linear and arcsinh transforms with GatingML reference tests; job cancellation/progress; deterministic RNG.
- App shell: rail, stage, inspector, status bar, ⌘K command palette over a single command registry, light/dark tokens, FCS drop zone that summarises files through the Rust engine (WASM in a worker, or native in Tauri).
- Undo/redo command log (Immer patches) with tests.
- CI: Rust fmt/clippy/nextest, wasm build with size budget, web lint/typecheck/unit/build, Playwright e2e, Tauri matrix (Windows, macOS universal, Linux), Pages deploy, tagged releases, Dependabot.
- Linux: project-local toolchain under `.tools/`, `env.sh`, `scripts/bootstrap.sh`, Slurm batch template.
