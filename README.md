<p align="center"><img src="brand/logo.svg" alt="FlowState by TRIG" width="320"></p>

# FlowState

A flow cytometry analysis application in the spirit of FlowJo and OMIQ. It runs in the browser
(Rust compiled to WebAssembly) and as a desktop app (Tauri) from one codebase. Files are parsed and
analysed locally; nothing is uploaded.

## What it does

| Area | Features |
|---|---|
| Files | FCS 2.0/3.0/3.1 (int, float, double, all byte orders, `$PnE`/`$PnG`), spillover keywords, drag-drop of files and folders, FCS/CSV export of any population, `.flowstate` project bundles with autosave |
| Transforms | linear, log, logicle, FlowJo biexponential, arcsinh; per-parameter, per-sample, presets; live histograms |
| Compensation | spillover matrix editor with heat map, live preview, CSV import/export, auto-compensation from single stains, per-sample assignment |
| Gating | rectangle, polygon, ellipse, quadrant, range, boolean gates; population tree with live counts; group gates with per-sample tailoring; undo/redo; density, contour, dot and histogram plots; overlays |
| Statistics | count, %parent, %total, mean, median, geometric mean, SD, CV, robust CV, percentiles; table editor with CSV/Excel export |
| Layouts | page editor with plots, overlays, text and tables; iterate over samples; SVG, PNG, PDF and batch export |
| Analysis | PCA, t-SNE (standard and opt-SNE), UMAP, k-means, FlowSOM (with consensus metaclustering), PhenoGraph; heat maps, MEM scores, MST view, clusters to gates |
| QC | flow-rate, signal-stability, margin and doublet checks with one-click exclusion |
| CyTOF | bead normalisation, single-cell debarcoding, Gaussian-parameter filtering |
| FlowJo import | `.wsp` and Gating-ML 2.0 import with a per-population count verification table |

Open the app and press **Try with sample data**, or drop your own `.fcs` files. Press Ctrl/Cmd+K
for the command palette. Number keys 1 to 7 switch screens.

## Install

Download an installer from the Releases page (Windows `.exe`/`.msi`, macOS `.dmg`, Linux `.AppImage`/`.deb`).
Builds are unsigned: on Windows choose "More info" then "Run anyway"; on macOS run
`xattr -dr com.apple.quarantine /Applications/FlowState.app`.

## Develop

```bash
source env.sh && scripts/bootstrap.sh   # once (project-local toolchain)
pnpm build:wasm                         # Rust to wasm
pnpm dev                                # http://localhost:5173
cargo nextest run && pnpm test          # unit tests
pnpm --filter @flowstate/e2e test       # Playwright (build the web app first)
```

Architecture notes are in `docs/engineering/` (engine RPC contract, correctness traps, algorithm
notes, FlowJo format coverage). Desktop installers are built by GitHub Actions only.
