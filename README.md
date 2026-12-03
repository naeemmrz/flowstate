<p align="center"><img src="brand/logo.png" alt="FlowState" width="240"></p>

# FlowState

**Fast, lightweight cytometry analysis for the desktop and the browser.**

FlowState takes you from FCS files to figures in one window. Load data from fluorescence or mass
cytometers, compensate, transform, gate, cluster and compare groups, then lay out publication
figures and export the numbers. It is small to install, stays responsive on large files,
and keeps every step visible, undoable and reproducible.

> **For research use only (RUO).** FlowState is not a medical device and is not intended for diagnosis, treatment decisions or any other clinical use.

- **Quick.** The analysis engine is written in Rust. Plots, gates and statistics update as you drag.
- **Dependable.** Every action is an undoable command, projects autosave, and results are checked
  against independent tools (flowCore and FlowKit) on public data.
- **One tool for both worlds.** Conventional fluorescence with compensation, and CyTOF with arcsinh
  scales, bead normalisation and debarcoding, side by side in the same project.
- **From gates to groups.** Tag samples, group them, run FlowSOM, UMAP, t-SNE or PhenoGraph, and
  test differences between conditions with paired and unpaired statistics.
- **Open and portable.** A Windows installer, a desktop build for macOS and Linux from source, or any
  modern browser from a static folder. Projects are single `.flowstate` files.

## Your data stay on your computer

FlowState has no server and no account. In the browser the files are read by WebAssembly inside the
page; in the desktop app they are read by native code. Nothing is uploaded and nothing is collected.
The only network request the app can make is the version check you start yourself on the About page.

## What it does

| Area | Features |
|---|---|
| Files | FCS 2.0/3.0/3.1 (int, float, double, all byte orders, `$PnE`/`$PnG`), spillover keywords, drag-drop of files and folders (a folder becomes a group), sample tables (CSV) that tag samples by file name, FCS/CSV export of any population |
| Projects | `.flowstate` project files that carry the data with them, save in place, autosave, recent projects |
| Transforms | linear, log, logicle, biexponential, arcsinh; per parameter and per sample, with live histograms |
| Compensation | spillover matrices from the files, per group; editable copies with live pair plots, CSV import/export, compensation from single-stain controls |
| Gating | rectangle, polygon, ellipse, quadrant, range, magnetic and boolean gates; population tree with live counts; group gates with per-sample adjustments; undo/redo; density, contour, dot and histogram plots; overlays |
| Statistics | count, %parent, %total, mean, median, geometric mean, SD, CV, robust CV, percentiles, mode; tables exported as CSV, TSV, CSV for Excel or LIMS, and Prism; charts with paired and unpaired tests |
| Figures | multi-page layout editor with plots, overlays, charts, text and tables; gating-strategy pages; one page per sample in a click; SVG, PNG and PDF export |
| Analysis | PCA, t-SNE (standard and opt-SNE), UMAP, k-means, FlowSOM with metaclustering, PhenoGraph; heat maps, MEM scores, MST view, merging tables, clusters to gates; differential abundance and state between conditions |
| QC | flow-rate, signal-stability, margin and doublet checks with one-click exclusion |
| Mass cytometry | bead normalisation, single-cell debarcoding, Gaussian-parameter filtering |
| Interoperability | import of FlowJo `.wsp` workspaces and Gating-ML 2.0, with a per-population count check; export of gates as Gating-ML 2.0 (counts identical in FlowKit) and tables as Excel workbooks |

## Start in two minutes

Open the app and press **Try with sample data**. It loads two public data sets in two groups:
`conventional_facs` (8-colour intracellular cytokine staining) and `cytof` (BCR-XL stimulation of
PBMCs, mass cytometry). Or drop your own `.fcs` files. Press Ctrl/Cmd+K for the command palette,
F1 for Help (what the words mean) and `?` for the keyboard shortcuts; number keys 1 to 7 switch screens.

Two step-by-step tutorials use those data, from the FCS files to the results:

- [Conventional flow cytometry: intracellular cytokine staining](docs/guide/tutorial-facs-ics.md)
- [Mass cytometry: B-cell receptor signalling](docs/guide/tutorial-cytof-bcrxl.md)

## Install

- **Windows:** download `FlowState_<version>_x64-setup.exe` from the Releases page. It installs for
  your user only, with no administrator rights. The installer is not code-signed yet, so Windows may
  show "Windows protected your PC": choose "More info", then "Run anyway"
  ([details](docs/engineering/windows-signing.md)).
- **Browser limit:** the browser build holds up to about 3.6 GB of event data per tab (less on computers with under 8 GB of memory; a WebAssembly limit) and asks before loading more; the desktop app has no such limit.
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

## Licence

FlowState is free software: you can redistribute it and/or modify it under the terms of the
GNU General Public License, version 3 ([LICENSE](LICENSE)). It comes with no warranty.

## Credits

Created by Naeem Abdul Ghafoor (TRIG lab, University of Oxford).
