<p align="center"><img src="brand/logo.png" alt="FlowState" width="240"></p>

# FlowState

A modern, open-access tool for analysing and visualising flow cytometry data. It runs on Windows,
macOS and Linux, as a desktop app or in any modern browser. Files are read and analysed on your
own computer; nothing is uploaded.

## What it does

| Area | Features |
|---|---|
| Files | FCS 2.0/3.0/3.1 (int, float, double, all byte orders, `$PnE`/`$PnG`), spillover keywords, drag-drop of files and folders (a folder becomes a group), FCS/CSV export of any population |
| Projects | `.flowstate` project files that carry the data with them, save in place, autosave, recent projects |
| Transforms | linear, log, logicle, biexponential, arcsinh; per parameter and per sample, with live histograms |
| Compensation | acquisition matrices per group, editable copies with live pair plots, CSV import/export, compensation from single-stain controls |
| Gating | rectangle, polygon, ellipse, quadrant, range, magnetic and boolean gates; population tree with live counts; group gates with per-sample adjustments; undo/redo; density, contour, dot and histogram plots; overlays |
| Statistics | count, %parent, %total, mean, median, geometric mean, SD, CV, robust CV, percentiles; tables with CSV/Excel export |
| Figures | multi-page layout editor with plots, overlays, text and tables; one page per sample in a click; SVG, PNG and PDF export |
| Analysis | PCA, t-SNE (standard and opt-SNE), UMAP, k-means, FlowSOM with metaclustering, PhenoGraph; heat maps, MEM scores, MST view, clusters to gates |
| QC | flow-rate, signal-stability, margin and doublet checks with one-click exclusion |
| Mass cytometry | bead normalisation, single-cell debarcoding, Gaussian-parameter filtering |
| Interoperability | import of FlowJo `.wsp` workspaces and Gating-ML 2.0, with a per-population count check |

Open the app and press **Try with sample data**, or drop your own `.fcs` files. Press Ctrl/Cmd+K
for the command palette. Number keys 1 to 7 switch screens.

## Install

- **Windows:** download `FlowState_<version>_x64-setup.exe` from the Releases page. The installer is
  unsigned, so choose "More info" then "Run anyway" if SmartScreen asks.
- **Any system, in the browser:** download `flowstate-web-<version>.zip` from the Releases page and
  serve the folder with any static web server.
- **macOS and Linux desktop app:** build it from source on that system: set up the toolchain as
  below, `cargo install tauri-cli --version "^2"`, then run `cargo tauri build` in
  `apps/desktop/src-tauri`. On macOS, an unsigned build needs
  `xattr -dr com.apple.quarantine /Applications/FlowState.app` before the first launch.

## Develop

```bash
source env.sh && scripts/bootstrap.sh   # once (project-local toolchain)
pnpm build:wasm                         # Rust to wasm
pnpm dev                                # http://localhost:5173
cargo nextest run && pnpm test          # unit tests
pnpm --filter @flowstate/e2e test       # Playwright (build the web app first)
scripts/verify-local.sh                 # lint, type-check, all unit tests, web build
scripts/build-windows-local.sh          # Windows installer, cross-compiled from Linux
```

The compute engine is written in Rust and runs natively in the desktop app and as WebAssembly in
the browser, from one codebase. Architecture notes are in `docs/engineering/` (engine API,
correctness notes, algorithm notes, workspace import coverage).

## Credits

Created by Naeem Abdul Ghafoor (TRIG lab, University of Oxford).
