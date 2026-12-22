# Architecture

In one paragraph: a column-major f32 `EventFrame` lives in the
Rust core; `flowstate-core` is the only public API; `flowstate-wasm` (browser, inside a Worker)
and the Tauri app (desktop, native) are thin transports; the TypeScript UI talks to one `Engine`
interface and never knows which transport it has. The saved document is an immutable
`WorkspaceDoc` mutated only through serialisable commands (Immer patches = undo stack =
autosave journal). Plots are GPU-binned (WebGPU, WebGL2 fallback) with SVG axes/gates on top and
a deterministic Rust raster path for export.

## Layout

- `crates/*` — Rust workspace (`core` is the API; `wasm` and `apps/desktop/src-tauri` are transports).
- `packages/engine` — `Engine` interface, `WasmEngine`, `TauriEngine`, `FakeEngine`.
- `packages/state` — document, commands, undo/redo, store.
- `packages/ui` — design tokens, shell, command registry, views.
- `packages/plot-engine` — rendering backends.
- `crates/mcp` — the bridge between Claude Code and the window ([claude-bridge.md](claude-bridge.md)).
- `apps/web` — Vite entry. `apps/desktop` — Tauri (built by `scripts/build-windows-local.sh`).

## Invariants

1. Gate geometry is stored in scale (transformed, compensated) space.
2. Event order is file order. Every stochastic step takes a stored seed.
3. The UI never blocks: compute runs in the worker / natively; the main thread owns the document, GPU and DOM.
4. Saved state is Zustand; ephemeral state is Jotai. Nothing else.
