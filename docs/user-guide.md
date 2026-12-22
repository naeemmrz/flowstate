# FlowState user guide

FlowState runs in your browser or as a desktop app.

## Getting help in the app

- **Help** in the left bar, or F1, opens a short **Concepts** page: what a sample, group, gate and population, compensation and scales, preset, table, layout and run are. Its second page, **Keyboard shortcuts**, is also opened by `?` (anywhere except in a text field). Help links to this guide ("User guide (online)").
- **Ctrl+K** (⌘K on a Mac) opens the command palette, which lists every action.
- The **Getting started** card on an empty Workspace lists four steps. Gating, Layout and Export open once there is data ("Add data first"). With data the card shrinks to one line on Workspace ("1 of 4 done · Next: Gating") and ticks the steps as you do them, until you dismiss it; Help brings it back.

## A first analysis in four steps

1. **Add data.** In Workspace, drop FCS files (or a folder, a FlowJo workspace, or a `.flowstate` project) onto the page, press "Import FCS files…", or use "Try with sample data" (the status bar shows its progress). A column you add (Keyword column, Add column…, Sample table…) is scrolled into view; when the table is wider than the panel, a button such as "2 more columns →" takes you to the rest.
2. **Gating.** Pick axes (press X or Y), draw gates with the tools above the plot, and type a name; drawing and naming are one undo step. Each gate shows its count and percentage of its parent in the population tree. A gate drawn onto the end of an axis (a side let go within a few pixels of the frame) stays there, and at the top of the scale it includes the events stored exactly at the maximum. Events beyond the end of the axis are not in the gate: the Inspector says how many ("4,008 events lie beyond the axis here and are not in the gate") and offers **Include events beyond the axis**. Settings > "Gates drawn to the axis" can include them straight away, as in FlowJo.
3. **Layout.** In the Layout editor make a **Gating strategy page** (every gate on its parent, in hierarchy order) or create a page from the current plot, add plots, overlays, tables, charts and text, and tidy them into a grid.
4. **Export.** Layout pages export to PDF, SVG and PNG; tables to CSV, TSV, CSV for Excel or LIMS, and Prism (see below).

## Tutorials with public data

Two complete analyses, step by step, with the numbers you should see:

- [Conventional flow cytometry: 8-colour intracellular cytokine staining](guide/tutorial-facs-ics.md). Compensation, logicle scales, a gating hierarchy, a check against the FlowJo workspace, tables, a chart and a gating-strategy page (3 files, 50 MB).
- [Mass cytometry: reproducing a published analysis of BCR-XL stimulation of PBMCs](guide/tutorial-cytof-bcrxl.md). Arcsinh scales, FlowSOM clustering with consensus metaclustering, a merging table into named cell types, differential abundance and differential state with paired tests across 8 donors (16 files, 24 MB), compared step by step with the published result (Nowicka et al. 2017).

Get the data with `scripts/fetch-demo-data.sh`, or download `flowstate-demo-data.zip` from the latest release. "Try with sample data" loads the same files. More on charts: [Charts](guide/charts.md).

## Starting and saving

- **When FlowState starts** (Settings): with "Ask me", every start and every reload that finds a session from last time asks **Welcome back**: Continue, New project, Open file… or Recent…. The session is already open behind the question. With "Continue where I left off" it comes back without asking, with a short "Last session restored" note.
- **Save project…** (Ctrl+S) writes a `.flowstate` file that holds the FCS data, compensation, gates, tables, charts, layouts and analysis results. Browsers that cannot write to a chosen file download a copy to your Downloads folder instead, and say so. If the project's file was moved, renamed or deleted since it was opened, Save asks where to save it (Save as) instead of failing.
- The first save of a project without a name suggests one: the project's own name; else its group, when it has just one named group; else the first sample's file name; else "FlowState <date>".
- **Open project…** (Ctrl+O) always opens a file chooser. **Open recent…** lists projects and recoverable sessions under the name of their file (or group or first sample).
- The project is also autosaved in the browser; the status bar shows when.
- **Display settings belong to the computer, not to the project.** Theme, interface density, text size, raised signs and the other preferences in Settings are saved on this computer and apply to every project; they are not stored in the `.flowstate` file.

## Tabs: several projects at once

Each tab at the top of the window is a separate FlowState with its own project, undo history and data, like tabs in a browser.

- **+** (or Alt+T) opens an empty tab; the desktop app also takes Ctrl+T (⌘T on a Mac). Click a tab to bring it to the front, drag tabs to reorder them, middle-click or press Alt+W to close one (Ctrl+W in the desktop app on Windows and Linux). Alt+Page Down / Page Up go to the next or previous tab; in the desktop app Ctrl+Tab and Ctrl+1..9 do too.
- When the tabs do not fit, the bar scrolls by whole tabs; the **All tabs** button beside + shows the count and opens a list of every tab.
- A tab's menu (right-click, or the menu key) opens under the tab. It can move the tab to a window of its own (the project goes with it); so does dragging the tab off the bar. The web version may ask to allow pop-ups once.
- A tab with changes not saved to a file shows a dot. Closing it asks whether to save; either way its autosave stays in Open recent.
- Opening a `.flowstate` file from outside the app (double-click, a second launch) uses the front tab when it is empty, otherwise a new tab.
- A reload brings back the tabs; the desktop app brings them back after a restart too, each with its project.
- Every tab keeps its own data in memory (see Memory below).

Messages appear at the bottom right, above the status bar. They go by themselves after a few seconds (longer with an Undo button) and stay while the pointer is over them.

## Gating tools worth knowing

- **Fit** (F) shows the plotted population: every event except the few far outliers at either end (at most 0.1% each side), so a handful of saturated or stray events cannot squash the plot. When it leaves some off it says so, and **Fit again** shows every event. **Reset** (Ctrl+0) returns to the window the plot opened with, also after Fit. The **Pan** tool (H, the hand next to Select) drags the view and zooms with the scroll wheel; gates stay put and cannot be selected or moved while it is on. To set the window yourself, click the scale tag of an axis (Lin, Logicle, Asinh) and type Min and Max (`500K`, `-2k`). A scale chosen there applies at once.
- **From the keyboard**: F6 focuses the plot; Enter then makes a gate with the current tool (a polygon over the middle of the view, a quadrant centred in the dip between the populations on each axis, a magnetic gate around the densest population), with the name box open. Arrow keys move the selected gate.
- **New gate from coordinates…** (Ctrl+K) makes a rectangle, ellipse, range or polygon from typed values in the parameters' own units; a polygon takes one `x, y` pair per line. In the Inspector a typed value outside the accepted range is refused with a red outline and the range; a value that is accepted but lies beyond the axis is marked with a dashed outline.
- **Backgating** (B): select a population, switch Backgate on, then look at the plots of the populations above it: its events are drawn over them in its colour.
- **Quadrants** can be tilted arm by arm: the cross has four arms meeting at the centre, and each turns on its own. Select the quadrant, then drag the round handle where an arm meets the edge of the plot (Shift+drag turns the whole line), or type each arm's angle in the Inspector (Left, Right, Top, Bottom arm; up to 75°). Arms keep at least 5° apart, so every event stays in exactly one quadrant.
- **Overlay** in Gating can add samples of other groups; the same population is found by its path, and a group without it is greyed out.
- Mass cytometry samples open on their first two marker channels.
- Names like `CD3+ CD4-` show raised signs; turn that off in Settings ("Raised + and − in names").
- Several axis or plot-type changes in a row are one undo step.

## The population tree

- **Keyboard**: the arrow keys move focus and selection together; Right opens a branch or goes to its first child, Left closes it or goes to the parent; Home and End go to the first and last row; typing letters jumps to the next population starting with them. F2 renames, Delete deletes (a gate with child gates, or one that a table, chart or layout uses, asks first) and Enter plots the selected row. The keyboard sheet (`?`) lists these keys.
- **Order**: drag a row onto the upper or lower third of another to put it above or below (a line shows where); the middle moves it inside. Move up and Move down in the right-click menu, or Alt+Up and Alt+Down, do the same. The order is saved and is the order of tables, strategy pages and exports.
- **Moving a gate**: Cut (Ctrl+X) marks a gate and Ctrl+V on another population moves it there with its child gates, in one undo step; **Move to…** in the right-click menu picks the new parent from a list. When the new parent already has a population of that name, the moved gate becomes "CD107a+ (2)" and the message says so.
- A sample with its own version of some gates (Inspector, "Edit for this sample only") is marked **tailored** in the sample lists of Workspace and Gating.
- Moving samples to a group with no gates asks whether to copy the current group's gates (the copy is separate from then on) or start the group empty.

## Compensation

- The matrix stored in the FCS files is the **spillover matrix from the file**; **Use spillover from the file** applies it, **No compensation** turns compensation off and **Edit matrix** makes an editable copy. Editing a matrix computed from controls or imported also makes an edited copy, so the original keeps its values and origin; the samples keep using the original until the copy is applied. A copy shows its changes against the matrix it was copied from, and **Reset** goes back to that matrix. In the matrix, Enter keeps the value and stays on the cell, the arrow keys move between cells and Escape leaves the matrix.
- An imported or pasted matrix is applied to the group at once (the box **Override spillover from the file** is ticked; untick it, or press Use spillover from the file, to go back). Pasted matrices are named "<date>_pasted", imported ones after their file. Headers may be detector names or stain names ($PnS, e.g. "CD4-PerCP-Cy5.5-A" or just "CD4"): stain names are read as their detectors, a Time row that takes part in no spillover is left out, and the panel lists both before the matrix is added.
- A deleted spillover matrix from the file can be brought back, also in a later session: the group says it was removed, and **Restore from file** reads it again from the FCS keywords.
- An identity matrix (every value off the diagonal 0) is flagged: compensation then changes nothing.
- **From controls…** computes a matrix from single-stain controls (beads or cells). Each control's file is matched to the detector its name or stain names ("…_Compensation_BL1-A", "SinglLabelControls_LD-NIR" for the "LD-Fixable Near IR-A" stain); FMO controls are left out, and when two sets of controls cover the same detectors (bead compensation controls and single-stained cells), one control per detector is kept, from the compensation set. Method: events at the top of any detector's range (saturated) are left out; each control is split into negative and positive events by a 2-means threshold on its own detector; the spillover of fluorochrome *i* into detector *j* is (median positive − median negative in *j*) / (the same in *i*). With an **unstained** control picked, its medians are the negatives for every control (choose one that matches the controls: an unstained cell tube for cell controls, none for beads, which carry their own negatives). The Inspector lists, for each control, the positive and negative events used, their medians and the saturated events left out, and flags a control with fewer than 100 positive events.
- The compensation previews (one pair and All plots) pile events that fall beyond a scale on its edge, at their place along it, and say how many ("19% below axis"): an over-compensated population (a single stain pushed far below zero in another detector) shows as a stripe on the edge instead of vanishing.

## Tables and exports

- **Counts and % parent** uses the selected group when it has gates, otherwise the gated group with the most samples. Type in **Find a column…** to add a statistic by name ("cd8 ifng+ median ifng apc"); statistics on the displayed scale name it in their header ("(logicle 0-1)", "(arcsinh, cofactor 5)"), and Mode is taken on the displayed scale, as FlowJo does.
- **CSV** keeps full precision (UTF-8, LF line endings, no footnote rows); the **Decimals** menu rounds it. **More formats…** has TSV (the CSV, tab-separated), CSV for LIMS, CSV for Excel (with a BOM and CRLF endings, rounded as on screen when Decimals is Auto), a long CSV with one row per sample and statistic, the footnotes as a text file, and Prism grouped tables. **Excel workbook (.xlsx)** saves the table as a native workbook with the CSV's name: numbers are numeric cells (rounded to Decimals when set; on Auto the cell keeps full precision and its number format shows the decimals of the screen), the header row is frozen, and a cell with no value is empty with the reason as a cell comment.
- **Gating-ML export** (Gating › More › **Export gates as Gating-ML…**, also in the command palette) saves the group's gates, or the selected gate with the populations inside it and the gates it depends on, as `<group>_gates.xml`, an ISAC Gating-ML 2.0 file that FlowJo, FlowKit and FlowState read. When the sample has gates edited for it alone, choose the group gates or **this sample's version**. Rectangles, ranges, polygons, ellipses, quadrants (tilted ones as four polygons) and AND/OR/NOT gates keep their scale (logicle, log, arcsinh, linear; a FlowJo biexponential scale is written as the matching logicle) and refer to the sample's compensation (the FCS file's own matrix, or the matrix written into the file). Time is written in seconds, as FlowJo reads it. Counts from the file match FlowState's exactly (checked with FlowKit on the 8-colour ICS data).
- **Layout export** (Export menu): the page or all pages as PDF, SVG and PNG (150, 300 or 600 dpi; PNG covers the content only or the whole page), all samples as one PDF or a PNG zip, and **One PDF per sample, with header (zip)**, saved as `<layout>_per_sample.zip`. File names join words with underscores. SVG pages are sized in points (`width="842pt"` for A4 landscape), so drawing programs open them at their real size.
- **Gating strategy page**: one plot per gate on its parent, for a chosen sample; with several groups, "One page per sample (n) of <group>" and "Cover every group" make a page for each sample.
- **Sample of several items**: select plots, overlays, tables or labels (Ctrl+click, Shift+click or drag a box) and pick one **Sample** in the Inspector to change them all; it reads Mixed while they differ, and overlays that compare samples keep theirs.
- **Text items** take the tokens `{sample}`, `{population}` (the nearest plot's), `{group}`, `{layout}` and `{date}`; a `{word}` that is not a token is flagged in the Inspector.
- **Panels from different cytometers**: when a sample lacks a parameter's name but has exactly one channel stained with it ($PnS), Layout plots, overlays, gate labels and tables read that channel and say so ("CD3 = PE-Cy7-A"); samples still left out are named under the plot ("Left out: …"). Gating and the Table editor do not match silently: the plot offers **Use PE-Cy7-A (CD3)**, or **Map channels…** for the sample or the group, and show "—" until it is mapped.
- **Charts** (Tables, Charts tab) open 90 mm wide, 140 mm with two panels and 180 mm with three or more; Save PNG records its dpi, so a 90 mm figure imports at 90 mm. See [Charts](guide/charts.md).

## Clinical reports and LIMS files

- **CSV files hold data only.** Tables CSV, Long CSV and Prism files have no footnote rows; "Footnotes (text file)" in More formats saves them (tailored gates, subsamples, geometric mean) separately.
- **CSV for LIMS**: one header row of plain ASCII names (`-` and `+` instead of unicode minus, `pct` for `%`), values rounded as the Decimals control says (the on-screen rounding on Auto), no footnote rows. Statistics on the displayed scale (0-1 values) are left out unless you pick "CSV for LIMS with the scale columns".
- **One PDF per sample**: each page has a header block with the sample name, file name, acquisition date and time (`$DATE`, `$BTIM`), export date, layout and the preset last applied or saved, the operator (the PDF author field in the layout inspector, else `$OP`), the QC flag and the counts and % of parent of every gate.
- **QC flag**: QC reports flagged events, it never deletes them. Add the "QC flag" column (Tables, "Keyword / tag") for `pass` (under 5% of events flagged) or `review` per sample; the same flag is in the per-sample PDF header.
- **Absolute counts (cells/µL)** with counting beads: give each sample the tags `beads_per_test` and `volume_ul` (Workspace, Add column…; keywords of those names also work), gate the beads, then add the statistic "Absolute count (cells/µL)" in Tables and pick the Beads population. Cells/µL = events in the population / events in the beads gate x beads per test / volume (µL). Samples without both tags show an empty cell with the reason in its tooltip.
- **Gating presets** apply exactly as saved: "Move gates to follow this data" is off unless you tick it. Saving a preset says when per-sample (tailored) edits are not included.

## Analysis

- **Markers only** (the default selection for clustering and embeddings) leaves out Time, scatter widths, event length, barcode channels (BC1–BC7, Pd102–Pd110), DNA (Ir191/193), beads and other technical channels; the form lists what it left out. With barcodes in, a UMAP separates the files rather than the cells.
- **Merge metaclusters** takes a merging table (`cluster,population`, pasted or loaded from a file, as in CATALYST): one re-run makes every merge, and the cluster gates take the population names. **Export merging table** saves the current one.
- A second run of the same kind starts with the previous run's seed and settings; runs are saved in the project and come back without recomputing.

## Claude

Claude Desktop or Claude Code can work in the open project alongside you. See [Working with
Claude](guide/claude.md) for the setup and for what it sends to Anthropic.

## Memory

- **Browser**: the samples live in the browser engine, which can use about 3.6 GB on a computer with 8 GB of memory or more (about 45 % of the computer's memory below that, for example about 1.8 GB on a 4 GB machine). Loaded samples take about 1.1 times their event data (events x parameters x 4 bytes). The status bar shows the estimate against that budget ("Memory ~1.51 GB of 3.60 GB"); its tooltip says what it counts. Analyses run in a second engine with its own memory.
- Before an import would take the engine over the budget, FlowState asks: load everything anyway (only under the hard limit of about 3.6 GB of event data), a subsample of every file, only the files that fit, or none. An analysis that would not fit is held back with a size that does ("Use at most N events…").
- Each tab has its own engines; with several tabs the meter's tooltip also gives the total for the window.
- **Desktop app**: no such limit. The engine runs natively and the meter shows the app's memory against the computer's.

## Terms

- **Keyword column**: a column showing a value from the FCS file's header (for example `$DATE` or a sample label).
- **Add column…**: a free-text label (tag) you type per sample, in a column you name (shown with `#` in its header).
- **Combine populations**: a new population built from others with AND, OR or NOT.
- **Gating strategy page**: a layout page plotting every gate on its parent, in hierarchy order.
- **Axis scale** (Linear, Log, Logicle, Biexponential, Arcsinh): how values are laid out along an axis. Logicle suits compensated fluorescence (negative values stay visible), Asinh mass cytometry, Linear scatter.

## Keyboard

Press `?` for the shortcut sheet, F1 for Help and Ctrl+K for the command palette, which lists every action.
