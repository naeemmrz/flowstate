# FlowState user guide

FlowState runs in your browser or as a desktop app.

## A first analysis in four steps

1. **Add data.** In Workspace, drop FCS files (or a folder, a FlowJo workspace, or a `.flowstate` project) onto the page, press "Import FCS files…", or use "Try with sample data".
2. **Gating.** Pick axes (press X or Y), draw gates with the tools above the plot, and name them. Each gate shows its count and percentage of its parent in the population tree. A gate drawn onto the end of an axis (a click on the axis, or a rectangle dragged past it) stays there: events off the scale beyond it are not in the gate. To include them, press **Include events beyond the axis** in the Inspector; Settings > "Gates drawn to the axis" can make that automatic, as in FlowJo.
3. **Layout.** In the Layout editor create a page from the current plot, add plots, tables and text, and tidy them into a grid ("Tidy" or "2x2 plots of the population").
4. **Export.** Layout pages export to PDF, SVG and PNG (PNG is cropped to the content unless you choose "Whole page"). Tables export to CSV, TSV or Prism.

## Tutorials with public data

Two complete analyses, step by step, with the numbers you should see:

- [Conventional flow cytometry: 8-colour intracellular cytokine staining](guide/tutorial-facs-ics.md). Compensation, logicle scales, a gating hierarchy, a check against the FlowJo workspace, tables, a chart and a gating-strategy page (3 files, 50 MB).
- [Mass cytometry: reproducing a published analysis of BCR-XL stimulation of PBMCs](guide/tutorial-cytof-bcrxl.md). Arcsinh scales, FlowSOM clustering with consensus metaclustering, merging into named cell types, differential abundance and differential state with paired tests across 8 donors (16 files, 24 MB), compared step by step with the published result (Nowicka et al. 2017).

Get the data with `scripts/fetch-demo-data.sh`, or download `flowstate-demo-data.zip` from the latest release.

## Tabs: several projects at once

Each tab at the top of the window is a separate FlowState with its own project, undo history and data, like tabs in a browser.

- **+** (or Alt+T) opens an empty tab; the desktop app also takes Ctrl+T (⌘T on a Mac). Click a tab to bring it to the front, drag tabs to reorder them, middle-click or press Alt+W to close one (Ctrl+W in the desktop app on Windows and Linux). Alt+Page Down / Page Up go to the next or previous tab; in the desktop app Ctrl+Tab and Ctrl+1..9 do too.
- A tab with changes not saved to a file shows a dot. Closing it asks whether to save; either way its autosave stays in Open recent.
- Opening a `.flowstate` file from outside the app (double-click, a second launch) uses the front tab when it is empty, otherwise a new tab.
- Right-click a tab, or drag it off the tab bar, to move it to a window of its own (the project goes with it); the web version may ask to allow pop-ups once.
- A reload brings back the tabs; the desktop app brings them back after a restart too, each with its project.
- Every tab keeps its own data in memory. With many large projects open, close the tabs you are not using.

## Gating tools worth knowing

- **Fit** (F) shows every event of the plotted population. To set the window yourself, click the scale tag of an axis and type Min and Max (`500K`, `-2k`).
- **Backgating** (B): select a population, switch Backgate on, then look at the plots of the populations above it: its events are drawn over them in its colour.
- **Quadrants** can be tilted: select one, then drag the round handle where a line meets the edge of the plot, or type the horizontal and vertical line angles in the Inspector.
- Names like `CD3+ CD4-` show raised signs; turn that off in Settings > Plots.

## Saving

- "Save project…" (Ctrl+S) writes a `.flowstate` file. Browsers that cannot write to a chosen file download a copy to your Downloads folder instead, and say so.
- The first save of an untitled project suggests a name from its first named group or first sample (or the date), not "Untitled".
- The project is also autosaved in the browser; the status bar shows when. After a reload the last session is restored.

## Clinical reports and LIMS files

- **CSV files hold data only.** Tables CSV, Long CSV and Prism files have LF line endings and no footnote rows; "Footnotes (text file)" in the export menu saves them (tailored gates, subsamples, geometric mean) separately. "CSV for Excel" is the one variant with a BOM and CRLF endings.
- **CSV for LIMS** (Tables, More formats): one header row of plain ASCII names (`-` and `+` instead of unicode minus, `pct` for `%`), values rounded as the Decimals control says (the on-screen rounding on Auto), no footnote rows.
- **Counts and % parent** uses the selected group when it has gates, otherwise the gated group with the most samples.
- **One PDF per sample** (Layout, Export, "One PDF per sample, with header (zip)"): a zip with one PDF per sample. Each page has a header block with the sample name, file name, acquisition date and time (`$DATE`, `$BTIM`), export date, layout and the preset last applied or saved, the operator (the PDF author field in the layout inspector, else `$OP`), the QC flag and the counts and % of parent of every gate.
- **QC flag**: QC reports flagged events, it never deletes them. Add the "QC flag" column (Tables, "Keyword / tag") for `pass` (under 5% of events flagged) or `review` per sample; the same flag is in the per-sample PDF header.
- **Absolute counts (cells/µL)** with counting beads: give each sample the tags `beads_per_test` and `volume_ul` (Workspace, Add column…; keywords of those names also work), gate the beads, then add the statistic "Absolute count (cells/µL)" in Tables and pick the Beads population. Cells/µL = events in the population / events in the beads gate x beads per test / volume (µL). The column tooltip says the same. Samples without both tags show an empty cell with the reason in its tooltip.
- **Gating presets** apply exactly as saved: "Move gates to follow this data" is off unless you tick it. Saving a preset says when per-sample (tailored) edits are not included.

## Terms

- **Keyword column**: a column showing a value from the FCS file's header (for example `$DATE` or a sample label).
- **Add column…**: a free-text label (tag) you type per sample, in a column you name.
- **Combine populations**: a new population built from others with AND, OR or NOT.
- **Gating strategy page**: a layout page plotting every gate on its parent, in hierarchy order.
- **Axis scale** (Lin, Log, Logicle): how values are laid out along an axis. Use Logicle for compensated fluorescence so negative values stay visible.

## Keyboard

Press `?` for the shortcut sheet and Ctrl+K for the command palette, which lists every action.
