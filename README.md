# FlowState

A flow cytometry analysis application built to match and exceed FlowJo and OMIQ: conventional,
spectral and mass cytometry; FlowJo-style gating, layouts and tables; and a full catalogue of
dimensionality reduction, clustering, QC and modelling tools. Runs in the browser (WebAssembly)
and as a desktop app (Tauri) from one codebase. Your data never leaves your machine.

Status: **M0 bootstrap**. See `docs/engineering/` and the roadmap in the project plan.

## Develop

```bash
source env.sh && scripts/bootstrap.sh   # once
pnpm build:wasm:dev                     # Rust → wasm for the browser
pnpm dev                                # http://localhost:5173
cargo nextest run && pnpm test          # unit tests
```

Desktop installers are produced by GitHub Actions (`desktop.yml`).
