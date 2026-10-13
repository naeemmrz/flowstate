# Changelog

## 0.2.0

- Five colour themes (Dark default, Light, Midnight, Paper, High contrast) with plot colours tuned per theme.
- Magnetic gate tool (`M`) with grow/shrink buttons; rectangle-to-polygon conversion; gate right-click menu.
- Events-per-plot control (default 1,000,000) and dot-size controls in the gating view and layout items.
- Layout editor: Ctrl +/- zoom, Ctrl+click and marquee multi-select.
- Draggable inspector divider, hover tooltips on controls, new logo and icons.
- Axis picker spacing fix; BSC channels treated as scatter (linear).

## 0.1.0

First functional release.

- FCS reading (2.0/3.0/3.1; integer, float, double; all byte orders; `$PnE`/`$PnG`) and writing; CSV export.
- Transforms: linear, log, logicle, FlowJo biexponential, arcsinh.
- Compensation: matrix editor, CSV import/export, auto-compensation from single stains.
- Gating: rectangle, polygon, ellipse, quadrant, range and boolean gates; population tree with live counts;
  group gates with per-sample tailoring; undo/redo; density, contour, dot and histogram plots.
- Statistics and table editor with CSV/Excel export.
- Layout editor with SVG, PNG and PDF export, including one page per sample.
- Analysis: PCA, t-SNE, UMAP, k-means, FlowSOM, PhenoGraph; heat maps, MEM, clusters to gates.
- QC (flow rate, signal drift, margins, doublets) and CyTOF tools (bead normalisation, debarcoding, Gaussian filter).
- FlowJo `.wsp` and Gating-ML import with a per-population count verification table.
- Projects: autosave, `.flowstate` bundles, sample data for first run.
- Browser (WebAssembly) and desktop (Tauri) builds for Windows, macOS and Linux.

Known issues are listed in `docs/engineering/known-issues.md`.
