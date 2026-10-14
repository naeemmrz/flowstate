# Changelog

## 0.5.0

- Project files: Ctrl+S saves back to the same `.flowstate` file, Ctrl+Shift+S saves as; unsaved-changes dot in the status bar and window title; Save / Don't save / Cancel before a project is replaced or the window closed; drop a `.flowstate` file to open it; double-click `.flowstate` files on Windows.
- Asks where to save the project once data is first loaded; recent projects listed in the empty workspace and under "Open recent…".
- Fluorescence channels open on a log scale by default (scatter stays linear).
- Installer uses the FlowState logo.
- Compensation: edited, blank and computed matrices can be deleted (the acquisition matrix stays); pair plots update live while editing; single plot fills the panel width, all-pairs grid fills the width under the matrix with a single scroll bar.
- Layout editor: "Apply to all samples" creates one page per sample in the group; pages are labelled with their sample; the samples list is gone.
- Themes: FlowState Dark (default), FlowState Light, High contrast, and System.

## 0.4.0

- New FlowState logo and four logo-based themes (FlowState, FlowState Light, FlowState Dark, Paper) plus High contrast; a FlowState density colour map.
- About page reachable from every view; Settings with working defaults (point shape and size, events per plot, density colours, default scales, autosave, delete confirmation, interface density and text size).
- Circle/square point shapes now render correctly in gating and layout plots; density plots draw events coloured by density.
- Gating: zoom (Ctrl +/-/0, Ctrl+wheel, toolbar), square plot that fits the window, scrollable multi-plot grid, tighter default axis fitting.
- Layout editor: PowerPoint-style pages panel (thumbnails, reorder, add, duplicate, delete, per-sample previews); multi-page PDF export.
- Compensation: Groups -> group -> matrices tree, YYYYMMDD_edited copies, OVERRIDE ACQUISITION MATRIX switch, single/all pair plots, marker names in matrix headers.
- Web build now ships a freshly built engine.

## 0.3.0

- Point style: circle/square markers with a size control that now works (density plots draw markers); overlay legend inside/outside.
- Gating: full file names in the toolbar; Ctrl/Shift-select populations for a scrollable 2x2 plot grid.
- Compensation redesigned: per-group acquisition matrices, Use acquisition / None / Edit modes, pair plot for the selected cell, Height/Area toggle, automatic "{date} - {group}" copy on first edit.
- Dropping a folder creates a group named after it.
- Rail order: Workspace, Gating, Compensation, Tables, Layout, Analysis, QC; draggable dividers between panels; themed scrollbars.
- About page with credits and update check; native browser context menu suppressed.
- Release built locally (Windows installer cross-compiled; web zip). macOS and Linux installers are not part of this release.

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
