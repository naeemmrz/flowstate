# Changelog

## 1.1.0

- **Claude can work in the open project,** from Claude Desktop or Claude Code. Turned on in Settings › Claude (off by default), where one click connects either program, it gives Claude tools to look at plots and statistics, draw and adjust gates, set scales and compensation, run analyses, make tables, charts and strategy pages, and save files, in the window you are looking at. Every change is one undo step marked "Claude:". "Read only" lets it look without changing anything. See the [guide](docs/guide/claude.md), also for what is sent to Anthropic.
- **More colour scales for density plots, chosen beside the plot.** Pseudocolour (the blue to red scale of FlowJo and similar programs), Magma, Plasma and Turbo join Viridis, Inferno, Cividis, Greyscale and FlowState. The choice is under Plot style in the Gating inspector as well as in Settings, and the same scales are offered for layout pages.
- **The Gating view is tidier.** The plot sits on its own card, gate labels are drawn on a chip so they read over dense events, gate outlines are lighter, and each toolbar group is one control with the chosen item raised.
- The macOS app carries a (local, not Apple-issued) signature over the whole bundle, which it lacked; macOS still asks before it opens until the app is notarised.
- **FCS 3.2 files with a data type per parameter are read correctly.** Newer instruments write, for example, an integer Time beside floating-point signals (`$PnDATATYPE`); such a file was read with every column in the file's default type, which gives wrong values without a message. Exported FCS files no longer carry those keywords.
- **A project, workspace or FCS file from someone else is treated with more suspicion.**
  - Colours, font names and sizes in a `.flowstate` project are checked when it is opened. They are written into figures as they are, so a crafted project could put its own markup, script included, into the page when a chart or layout was shown, or make the app fetch an address when the population tree was drawn. Anything that is not a colour or a number is reset, and the repair is reported.
  - The app's page now carries a content security policy, in the browser and in the desktop app: script runs only from FlowState's own files, and nothing can be fetched from or sent to another server (the update check on the About page and the local Claude bridge excepted).
  - Table, QC, analysis and FCS-to-CSV exports write text that a spreadsheet would run as a formula (a cell starting with `=`, `+`, `-` or `@`, such as a keyword holding `=HYPERLINK(...)`) with a leading apostrophe, so it stays text. Numbers, negative ones included, are unchanged; Excel workbooks were never affected.
  - Files that could stop or freeze the engine are refused or read quickly: a FlowJo biexponential scale or a spillover matrix with an absurd size (both ended the engine), a spillover keyword claiming 65,536 detectors, thousands of parameters or gates sharing one name, and a Gating-ML file listing a long chain of gates child-first (each of these took from half a minute to over a minute).
- **"From controls…" no longer refuses a control because of one bad event.** A single event without a number (NaN or infinity) in a single-stain control made the split fail with "too few events (or no separation)"; such events are now left out, like saturated ones.
- A spillover matrix that names one detector twice is refused with a message saying so; it used to be accepted and left the second column uncompensated.
- An FCS file that keeps keywords in a supplemental TEXT segment now says that the segment is not read, so a missing spillover matrix is explained.
- With Claude set to **Read only**, `export_file` can no longer replace a file that exists.
- The Windows start script of the browser version serves only this computer also when it falls back to `python` (it listened on the local network in that case).
- **Renaming a gate is one undo step.** Pressing Enter in the name box committed the name twice, so the first Ctrl+Z appeared to do nothing. The step is now called "Rename gate" in the undo message.
- **QC says when a check could not run.** On a sample without a Time channel or without FSC-H, the Flow rate, Signal drift and Doublets tiles read "0 · 0.0%", as if the sample had passed; they now read "not checked", and the reason is given once.
- The command palette finds screens and themes by everyday words ("umap", "flowsom", "statistics", "pdf", "dark", "light").
- Smaller things: the analysis form says what to do when the chosen samples share no channels; a Gating-ML file opened before any FCS file says to import the files first; a parameter's range in the Workspace inspector is rounded (it could read 4.5450434684753); the "Welcome back" sentence reads as a sentence.
- The About page has a link for reporting problems and the reference to cite; the repository has a citation file, contribution notes and a security policy.
- The update check on the About page says what went wrong when GitHub does not answer, instead of calling the repository private.

## 1.0.0

The first public release.

Highlights
- **"From controls…" computes the matrix a cytometer would.** Checked on a real Attune NxT panel (8 bead controls): every value agrees with the instrument's own matrix to within a few tenths of a percent. Saturated events (at the top of a detector's range) are left out, so a bright control no longer drags its row down, and the Inspector lists, for each control, the events used: positive and negative counts and medians and how many saturated events were dropped, with a warning when a control is weak or when its row departs from the matrix the instrument wrote into the files by more than 3 points (cell controls with dead or autofluorescent cells often do). The defaults pick one control set (preferring files named "comp…"), never an FMO, and an unstained only from the same set.
- **Gates go back out as Gating-ML 2.0** (Gating › More › Export gates as Gating-ML…): every gate kind, scale, compensation and Boolean gate, readable by FlowKit and other Gating-ML tools, with the population names kept. Checked with FlowKit on the tutorial and test workspaces: every population count is identical. **Tables also export as native Excel workbooks (.xlsx)** with numeric cells and the on-screen decimals.
- **Gating-ML from FlowKit and FlowJo gates Time correctly.** Their files give Time in seconds; FlowState read them as raw ticks, so a Time gate kept almost no events and every population below it was wrong. Time is now converted with each sample's $TIMESTEP, and FlowKit's own 8-colour ICS file gives FlowKit's counts on every population.
- **Help explains the words.** Help (or F1) opens on a Concepts page: sample, group, gate and population, compensation and scales, preset, table, layout, run, and where the tutorials are. `?` opens the keyboard shortcuts. The Getting started card no longer leads to empty screens: its later steps open once there is data, and it stays, ticking steps off, until dismissed.
- **The population tree works like a tree.** Arrow keys move focus and selection together, so F2, Delete and Enter always act on the row you see selected; Home, End, Left, Right and typing a name work. Gates can be reordered (drop on the upper or lower third of a row, Move up / Move down, Alt+Up / Alt+Down), cut and pasted (Ctrl+X, Ctrl+V) or moved with "Move to…", in one undo step each. A moved gate never makes two populations with one name: it becomes "CD107a+ (2)" and the message says so.
- **A gate dragged to the corner covers the whole plot.** A side or polygon vertex let go within a few pixels of the frame ends at the axis limit (a polygon drawn "to the edge" left out the events between its vertices and the axis, 1.7% of a CD127− population on a real panel), and the Inspector then offers to include the events beyond the axis. A side at the top of the scale includes the events stored exactly at the maximum (saturated values). Imported gates keep FlowJo's rule.
- **Drawing and naming a gate is one undo step,** and several axis changes in a row are one step too.
- **The desktop app and the browser give the same numbers, to the last bit.** Both run the same Rust engine, but its maths functions (exp, log, pow, asinh…) came from each platform's own library, so t-SNE and UMAP drew a different picture on Windows than in the browser. Every such call now goes through one pure-Rust maths library; 558 engine calls on the test files, t-SNE and UMAP included, give identical bytes natively and in WebAssembly, and a test fails if a platform maths call comes back.
- **Analysis runs in the desktop app show their progress and can be cancelled,** as in the browser: the run works beside the tab, so plots and gating keep answering while it fits, and Cancel stops it. An engine error no longer closes the desktop window: the call fails with a message and the tab's data are reloaded, as the browser does. If the desktop engine does not start, a message says the tab fell back to the built-in engine instead of switching silently.
- **One honest memory figure in the browser.** The status-bar meter, the question before an import and the check before an analysis all measure the engine that holds the samples against the same, measured budget (about 3.6 GB of event data; less on computers with under 8 GB of memory). The meter no longer reads "over" when nothing is at risk, and an analysis that would run the engine out of memory is refused with a size that fits.
- **Saving never fails because the project's file moved.** When the `.flowstate` file was moved, renamed or deleted while the project was open (or its folder can no longer be written), Save says so and asks where to save it (Save as), also when closing with unsaved changes. Before, it stopped with "Save failed".
- **A saved project reopens without a false alarm.** Files whose header puts the end of the data one byte past the end of the file (the public CyTOF data among them) were reported as "cut off" on reopening; the data were intact. A byte or two of slack is now accepted, as the reader already did.

Gating
- **Quadrant arms turn one at a time.** A quadrant's cross has four arms from the centre, not two lines: dragging an arm's handle turns that arm alone, from the centre to the edge (Shift+drag turns the whole line). The Inspector has Left, Right, Top and Bottom arm angles. Arms keep 5° apart, so every event stays in exactly one quadrant. Projects with tilted quadrants open as before.
- **Events beyond the axis are counted on the plot.** A biex or logicle axis does not pile events past its limit on the edge, so a population there simply vanished (in a real CD4 single-stain control, a fifth of the cells sat left of the CD8 axis and the plot showed none). 2-D plots now mark them at that edge ("20% below axis"), as log-scale piles already were; the tooltip says they are not drawn and that a gate ending at the axis leaves them out unless opened from the Inspector.
- **Quadrant names from Attune-style stains.** Stain labels that also name the fluorochrome ("Helios-PE-A", "FoxP3-Alexa Fluor™ 647-A") give quadrants named after the marker ("Helios− FoxP3+"), not the whole label.
- **Deep gating trees stay readable.** A shortened name never splits a marker's number ("CD25+ CD127−" falls back to "25+ 127−", not "5+ 7−", and "CD127" never reads as "…27", another marker); named markers keep their start ("Hel− Fox+", never "s− 3+"); stain labels in a gate name shorten to their markers ("Helios-PE-A− FoxP3-Alexa Fluor™ 647-A+" reads "Helios− FoxP3+" on plots and figures, never "A− … A+"). The Gating side panel starts wider on wide windows (up to 380 px).
- The statistics bar shows each parameter once; a plot with one parameter on both axes could leave the previous population's median beside the new one. Leaving a histogram for a 2-D plot no longer puts the same parameter on both axes. Ctrl+S saves while the gate-name box is open (the name typed so far is kept).
- **Pan tool** (H, the hand next to Select): drag the plot to move the view, scroll to zoom. Gates are locked while it is on, so adjusting the view never moves one.
- **Fit and Reset hold up against outliers.** Fit leaves off the few far events at either end (at most 0.1% each side) instead of squashing the plot to reach them, says so, and shows every event when pressed again. Reset always returns to the window the plot opened with; Fit used to overwrite that, so Reset changed nothing.
- Polygon, quadrant and magnetic gates can be made from the keyboard: with the plot focused, Enter makes one (a quadrant centred on the median of the plotted events) with the name box open. "New gate from coordinates" also takes a polygon as a list of vertices.
- Gate labels keep out of the way: never over a handle of the selected gate or a quadrant's centre and tilt handles, inside the top edge when a gate reaches the top of the plot, quadrant labels in their corners and off the lines, long names shortened in the middle (the whole name is the tooltip). Tree rows stay on one line; the Inspector's Name box shows the whole name.
- One number style for both ends of a range, in the axis range pop-up and the Inspector (-111 and 262,144; 3 and 9; 0.5 and 9.0), with only as many decimals as either end needs. A side at the axis limit reads as the limit itself.
- The axis-limit note says what it means: "4,008 events lie beyond the axis here and are not in the gate", or "this sample has no events beyond it". "Include events beyond the axis" stays offered either way, since the gate is shared by the group.
- A typed value outside the accepted range is refused with the range; one that is accepted but lies beyond the axis is marked as such.
- A scale picked in the axis pop-up applies at once; each scale tag's tooltip says what the scale is for.
- Overlays in Gating can take samples from other groups (Unstim vs Stim), finding the same population by its path.
- Mass-cytometry samples open on their first two marker channels, not Cell_length.
- "Apply selected gates to all groups" carries the gate as you see it, also when it is tailored to the sample on screen.
- A gate with no events shows "–" for its statistics; "% of parent" never rounds up to 100 % unless every event is in; boolean expressions wrap in the Inspector; raised + and − show in the stats strip, path, backgate chip and banner; names ending in a NOT sign ("IL2+-") raise only the marker's sign.
- Resizing the window during a drag puts the gate back instead of throwing it into a corner. A zoomed quadrant keeps a tilt handle wherever a line crosses the view; typing a tilt beyond 75° says it was held at 75°.
- The "Ranges differ" warning appears only when a gate on the plotted axis may come from a file with a very different range, never for mass-cytometry channels, so CyTOF plots no longer carry a false warning.
- Tailored samples are marked in the Gating sample list.
- Quadrant labels never lose the + and − that tell the four apart: a cramped label drops the words first, then shortens each marker ("…3⁺ …4⁻"), down to the signs. A gate's label fits its gate, and a label that would sit on another label or on the selected gate's edges moves to the nearest clear spot.
- Enter with the quadrant tool puts the centre in the dip between populations; with the magnetic tool it wraps the densest population at a usable size.
- Population tree names are shortened once, to the room the row really has, keeping every sign; deep rows indent less, so "CD4⁺ CD8⁻" never reads like "CD4⁻ CD8⁻".
- The name box that opens after drawing a quadrant names one quadrant: its tooltip and label say which ("upper-left quadrant"), and Tab moves to the next.
- Deleting a gate that a table, chart or layout uses says so first. Typing a quadrant tilt keeps every digit in the box.
- A shortened label never reads as another population: where words are dropped an ellipsis stays ("CD3⁺ CD4⁺ …"), and a shortening that saves no room is not made. Zoomed far in on a logicle or log axis, each axis keeps at least two labelled ticks (2×10⁴, 5×10⁴).

Compensation
- Pasted or imported matrices whose headers are stain names ("CD4-PerCP-Cy5.5", as spreadsheets carry them) are read as their detectors, and a Time row that takes part in no spillover is left out; the panel says so before the matrix is added. Imported matrices take the samples' detector order.
- The preview marks events beyond its axes ("◂ 20% below axis"), as Gating does, instead of hiding them.
- A file matrix that changes nothing says so in its name ("Spillover matrix from the file · identity") and in the Workspace chip's tooltip; several file matrices are named after the part of their samples' names that differs ("Compensation_BL1-A", not a shared 30-character prefix). Redo of the edit that made a copy opens that copy again. Transform boxes show whole numbers in full (T 1048576).
- **A deleted spillover matrix from the file can be restored, even in a later session** ("Restore from file"). The view says it was removed instead of claiming the files carry none.
- Pasted and imported matrices are applied to the group at once (a tick turns this off) and are named "<date>_pasted" or after the file. The mode buttons show what the data really use.
- The matrix says its size and shows fades where it scrolls, with sticky headers; below 1400 px the plot moves under the matrix. An identity matrix is flagged: compensation changes nothing. Several file matrices in a group are named after their samples.
- A removed file matrix reads "Removed: spillover matrix from the file" with its samples on their own line. Below 1700 px the matrix takes the full width (all 14 columns at 1440). Transform boxes show values as stored (4.41854, not cut).
- A double-click on a delete button removes one matrix, not the next one sliding under the pointer.
- **Editing a matrix computed from controls or imported makes an edited copy,** as editing the file's matrix does: the original keeps its values and its origin (and the control events listed for it), and the samples keep using it until the copy is applied. Escape leaves a matrix cell, so the next key is a shortcut again rather than a new value. Cells are as wide as the longest value, so "-15.089" shows whole. **An edited copy remembers what it was copied from:** the Inspector reads "Edited from “From controls 20261208”", the changed cells are counted and highlighted against that matrix (not the file's), and Reset goes back to it.

Workspace and FlowJo import
- A column you add is scrolled into view and never hidden under Compensation and Status; "N more columns →" says when the table is wider than the panel.
- Moving gated samples to a group with no gates asks whether to copy the gates or start empty.
- FlowJo's scales go to the group default when the samples share them, so files added later get the same scale.
- The verification table lists populations by sample in hierarchy order (differences first on request) and folds away; "not imported or approximated" lists only real losses, with group notes apart.
- Files skipped at your choice are listed apart from failures ("1 file skipped: already in the project"); a damaged FCS header reads "Not a readable FCS file (its header is damaged)".
- The sample table opens at its left edge and scrolls by whole columns, so the pinned Name never half covers a count. Long sample names are shortened in the middle, keeping the end that tells files apart.
- The Getting started card takes its own place instead of floating over the table; with the FlowJo check open the table keeps room for 8 rows; the move-to-group question handles long group names.
- The QC sample list shows whole sample names, wrapped, as Gating does: names that share a long prefix ("240611_…_Compensation_BL1-A") no longer all read the same.

Tables
- Sample names that share a long start are shortened in the middle, keeping the end that tells them apart, in the Table editor and in the Layout sample list.
- TSV export; CSV for Excel rounds as on screen; statistics on the displayed scale name it ("(logicle 0-1)") and are left out of CSV for LIMS unless asked; Mode is taken on the displayed scale, as FlowJo does; the Find-a-column list closes after a pick.
- Statistic headers name the scale whenever the samples that have the parameter share it.

Analysis
- Merge metaclusters takes a merging table (cluster,population, pasted or loaded, as in CATALYST) and exports the current one; merging shows its progress.
- Embedding legends use the cluster names; a second run starts with the previous seed and consensus setting; frequency-bar labels drop the shared prefix; colour-bar ticks no longer collide; heatmap settings survive merges and reloads.
- Progress and time left are right to the end of a large FlowSOM run; a run restarted after a reload records its time. The message that stops a run sits in the Run bar.
- **"Markers only" leaves out barcode, DNA and other technical channels** and says which: with the barcodes in, a default UMAP of the CyTOF data separated the files rather than the cells.
- Marker names stay readable in the run form at 125 % and 150 % display scaling; the merging-table box shows six rows.

Layout, figures and exports
- **Every plot in a PDF keeps its own image.** On a page with plots of several samples, plots whose upper half was empty (a population that sits low on its axes) could share one image in the PDF, so a figure showed one sample's events in another sample's plot. PNG and SVG exports were not affected.
- **Gate labels are cut only where another gate is beside them.** A narrow gate's name ("CD25+ CD127−") shows whole on the Gating plot and in figures when nothing else is drawn there, instead of being cut to the gate's width.
- **Figure titles keep what tells plots apart.** A title too long for its plot first gets smaller (down to two thirds of its size), shows the population by its markers ("Helios+ FoxP3−" for "Helios-PE-A+ FoxP3-Alexa Fluor™ 647-A−"), trims the sample name down to its last part (donor and condition), and only then shortens the population, never to a stub ("Live", not "Li…e"; "Hel+ Fox−", never "He…−"). A gate label in a figure that would be cut goes whole above its percentage when that fits (word by word beside a narrow gate), and is otherwise cut from its end, never at its start ("25+ …"). The header of "One PDF per sample" names quadrant populations by their markers, so the four never read alike. PNG exports lay text out at their own resolution, so titles are as wide as in the PDF and no longer run off the page.
- **A comparison page is printed once, under the samples it shows.** A page whose plots, overlays, tables and labels are each fixed to a sample goes into "All samples as one PDF" once (not once per sample under every other sample's name), into "One PDF per sample" only for the samples it shows, and its `{sample}` text names those samples; each sample's PDF keeps the layout's page order, and a sample no page shows gets no file instead of stopping the export. In "All samples as one PDF", a page that does not name its sample gets a small "Sample: …" line at its foot. Overlays comparing samples put what the samples share (e.g. the donor) in their default title, and each legend entry gives its n. The per-sample PDF header names the sample's own file, not the instrument's $FIL keyword that several files can share.
- **A population across samples takes its own row.** Plots added for ticked samples are laid out one population per row (5 samples, 5 columns), or over a few rows per population when the samples are many, so a row never mixes two populations. Plots side by side share one title size, and a sample name that must be shortened loses whole words ("…LINEB025", never "…MC12_LINEB025"). A comparison page is named after the layout in PNG zips and reads "5 samples compared" in the page strip. Strategy pages name quadrant sets by marker ("Helios/FoxP3 quadrants"); a signed quadrant label too wide for its quadrant shortens ("Hel− Fox+" over its percentage) instead of running over the split line, and in a quadrant too narrow for any name shows the percentage alone, a little smaller if need be (the name is its tooltip). Labels moved out of each other's way go to the nearest clear spot (a little sideways, or up rather than down onto their own gate's outline) and never stop on a third label. A label inside a gate narrower than it wraps ("Live" over "81.5%") to stay between the gate's sides, or sits just beside the gate. A title goes on two lines only when it would otherwise be cut, and then only for its own row. Axis titles may use the whole length of their tile before they shorten, so plots of one size carry the same axis titles.
- Plots added for ticked samples come after those already on the page, in the order the samples were ticked and are titled by the part of the sample name that sets them apart; overlay legends too. A page whose plots are each fixed to a sample is exported under the layout's name alone, not the name of the sample it happens to be drawn for.
- **A plot never shows one sample under another's name.** On a page that shows plots of another sample than the page's own, the default plot titles name their sample ("PBMC12_LINEA2 · Lymphocyte · n=22,106"; a long one keeps its end and the count is never cut), and a page whose plots are fixed to samples opens on the one most of them show. "Apply to all samples" says when items fixed to another sample keep it on every page. Overlay titles name the population they compare, and long legend names lose their middle rather than run off the plot. Gate labels on figures keep their signs ("CD25+ CD127−", never "CD…7-").
- **Change the sample of several plots at once, overlays included.** With several items selected, one Sample choice changes every plot, table, label and overlay that shows one sample; overlays that compare samples keep theirs, and the Inspector says so. A single plot, table or label shows its Sample at the top too, where the multi-selection has it.
- Layout SVGs are sized in points, so an A4 page opens at A4 and 8 pt text at 8 pt; chart PNGs record their dpi.
- A chart on a layout page no longer breaks on a sample that lacks one of its parameters. Overlays across cytometers match channels by stain name and say on the page which samples were left out.
- `{population}` is a text token; unknown tokens are flagged. Gate labels never cut the percentage.
- With several groups, the strategy dialog and "Apply to all samples" cover the plotted sample's group or every group, saying how many samples.
- Clearer export summaries, underscored file names, `<layout>_per_sample.zip`; a repeating page with nothing to draw for a sample is left out for it.
- The toolbar is two rows with Export always in view; the page fits the canvas width; charts with more panels open wider; the grid dialog fits at 1280 × 720; the editor reopens on the page and sample you left.
- A sample that lacks a parameter's name reads the one channel stained with it, in plots, gates, labels and tables, and the axis says so ("CD3 = PE-Cy7-A"); Gating and the Table editor keep the one-click channel mapping.
- Layout items reached with Tab are selected, so Delete, Ctrl+D and the arrow keys act on them. Gate labels on pages are shortened to their gate and quadrant labels keep their corners and signs. The chart Group by list puts tags and common keywords first. The "export finished" line goes by itself.
- **A population a sample cannot have reads "—" with the reason on Layout pages, never 0.** A table on a sample that lacks the gate's channel printed "0 0.00%" (a figure would have said no cells were alive) where the Tables view printed "—"; the two now agree.

Help, start-up and projects
- "Ask me" at start-up is honoured after a reload too; "Welcome back" and Open recent name sessions after their project, never "Untitled".
- Ctrl+O always opens a file chooser, also in browsers without the File System Access picker.
- "Try with sample data" shows its progress; first saves are named after the project's group, or the start its files' names share. The group-rule dialog opens on a tag or a keyword someone wrote (Condition), else the sample name, never an instrument keyword such as #FLOWRATE.
- The shortcut sheet lists the population tree keys and the keyboard gates; Help keeps one size between its pages and lists all five scales. Getting started ticks Export once a layout export has finished. Closing with unsaved changes says the autosave keeps them in Open recent.

Tabs and windows
- The tab bar scrolls by whole tabs with a shadow at the edge that hides more; "All tabs" is a button with the count. A tab's menu opens under the tab. Messages sit at the bottom right above the status bar and go by themselves.
- The All tabs menu stays inside the window and opens on the tab in front; menu tooltips open beside the menu.

Accessibility
- Plots have a text alternative (sample, population, events, axes, each gate with its count); new gates are announced; tree rows read as name, count and %; "Combine populations…" takes focus; reduced motion stops the pulses; with tabs on, the tab bar is reachable from the keyboard. The shortcuts dialog has a close button and scrolls at 150 % zoom.

Documentation
- Both tutorials re-run against this release: every count in the FACS tutorial can be reproduced from the corners it gives, the CyTOF tutorial uses a merging table, and their figures show the current app. The user guide and README are up to date.

Release
- **FlowState is free software under the GNU General Public License, version 3** (LICENSE); the About page and the Windows installer show it.
- Dependency updates, including fixes for security advisories in zod and DOMPurify.

## 0.7.19

Gating
- **A gate dragged to the edge of a fluorescence plot now reaches the edge.** On a linear fluorescence axis the fitted frame runs below 0 (compensated events are negative), but a dragged vertex or side stopped at 0, well short of the frame. The axis limit is now where the plot ends. Sides and vertices of an existing gate also stop at the frame instead of following the pointer past it, so a gate cannot be left running off the plot.
- **Quadrant lines turn by dragging.** A round handle sits where each quadrant line meets the edge of the plot (shown on the selected quadrant, and always on a tilted one): drag it to set the angle, back to the middle to straighten it. Dragging the centre or any line of a tilted quadrant moves all four gates; the arrow keys nudge it. The angles read as drawn on the plot even when the two axes have very different scales (FSC against a fluorescence channel). The Inspector fields stay for typing exact angles.
- The Min and Max boxes of the axis range pop-up sit side by side inside it (they ran out of the pop-up). Pop-ups scroll when the window is short (125-150% zoom), the toolbar focus ring is no longer clipped, and raised + and − also show in the plot header.
- Typing a tilt beyond 75° holds it at 75; Straighten is its own undo step.

Tabs and windows
- **A window's only tab can no longer be moved out.** It already is a window; moving it left an empty window behind and could be repeated without end. The menu item is hidden and a drag-out says why.
- The note a tab shows (blocked pop-up, only tab) fits the bar and goes after a few seconds.
- **Closing the last tab closes the window** (after the usual save question), as in a browser. The desktop app closes the window; in the web app a window FlowState opened closes, and the first browser tab, which a page cannot close, starts again with an empty tab.

Compensation
- **The spillover matrix from the file can be deleted.** A bin beside it in the list (or the Delete key) removes it from the samples that carry it; Undo brings it back (the list says so when nothing is left). Edited, computed and imported matrices could already be deleted; their bin is now always visible instead of only on hover.

## 0.7.18

Tabs
- **A tab can leave for a window of its own** (#63): right-click a tab (or press the menu key on it) and choose "Move to new window", drag it off the tab bar, or use the command "Move tab to a new window". The project goes with it, unsaved changes included, with no save question; the new window has its own tabs and can be dragged to another screen. In the desktop app the new window is a real application window. The browser may ask to allow pop-ups the first time.

Gating
- **Fit puts every event on the plot.** It used the 1st to 99th percentile with a margin, so about 2% of events stayed outside the axes. It now fits the exact smallest and largest value of the plotted population over the group's samples (a log scale falls back to the percentile at an end it cannot place), with a small margin.
- **Axis limits can be typed.** Click the scale tag of an axis (Lin, Log, Logicle) and set Min and Max in the parameter's own units (`500K`, `-2k`, `1e5`); Auto goes back. Works in the single plot and in the 2×2 grid, and refuses a window the wrong way round or one the scale cannot show.
- **No more shaded strips along the plot edges** while drawing: they marked the zone where a gate used to open to infinity, which is no longer the default, and looked like a wall. They show only with "Include events beyond the axis (FlowJo style)" in Settings. Dragging to the frame, or past it, reaches the axis limit.
- **Backgating** (B, or the Backgate button): select a population nested anywhere in the tree and switch it on; its events are drawn in its own colour over the plots of every population above it, up to all events, so you can see where it sits in the lymphocyte gate, the live/dead gate and so on. The plot says what is being traced. It stays on while you move up the tree and works in the grid too.
- **Raised + and − in population names** (default on; Settings > Plots): "CD3+ CD4-" reads CD3⁺ CD4⁻ in the tree and on plot labels. Hyphens inside names (HLA-DR) stay hyphens.
- **Quadrant lines can be tilted.** With a quadrant gate selected, the Inspector has Horizontal line (°) and Vertical line (°); the four gates change together in one undo step and every event stays in exactly one of them. A tilted quadrant is four polygons that run out beyond the axes; set both angles to 0 (or press Straighten) for the usual quadrant. Dragging the lines to an angle on the plot is not there yet.
- Parameter lists keep name, marker and laser/fluorophore on one line (wider list, long names end in "…" with the full name as a tooltip), so scrolling and picking no longer misalign.

Layout
- **Several plots selected: choose their sample once.** Plots, tables and labels in a multi-selection share a Sample choice (Mixed when they differ).

## 0.7.17

Tabs
- **Several projects at once, in tabs like a browser's.** The bar at the top of the window holds one tab per project; each tab is a whole FlowState with its own project, undo history, engine and data, so a long run in one never holds up another. **+** or Alt+T opens an empty tab, Alt+W closes one (asking about unsaved changes; the autosave stays in Open recent), Alt+Page Down / Page Up switch, tabs drag to reorder and middle-click closes. The desktop app also takes Ctrl+T, Ctrl+W, Ctrl+Tab and Ctrl+1..9 (⌘ on a Mac, where ⌘W still closes the window). A tab with changes not saved to a file shows a dot; the window title follows the tab in front. A reload brings the tabs back, and the desktop app reopens them after a restart. A `.flowstate` file opened from outside goes to the front tab when it is empty, otherwise to a new one. Theme and settings changed in one tab apply to all at once.
- A project not yet saved to a file is named in its tab (and the window title and the save question) after its first sample, so several such tabs can be told apart. With more tabs than fit, the bar scrolls to the tab in front, keeps **+** in view and adds an "All tabs" list. Alt+Shift+T goes to the tab bar from inside a tab; in the bar, arrow keys, Home, End and Delete work, and focus stays in the bar after closing. While a tab asks whether to save, the bar waits for the answer; Cancel returns to the tab that was in front. A reload brings each tab back to the view it was on, and only the first tab of a fresh start asks "Welcome back". The bar keeps its focus ring and unsaved dot in Windows High Contrast.

Gating
- **A gate drawn to the axis stays at the axis.** Clicking on or just past an axis while drawing a polygon, or dragging a rectangle or range past the frame, no longer runs the gate on beyond the axis (it could take in a long strip of off-scale events). The gate ends at the axis limit, and dragging a side or vertex past the frame stops it there too. When a gate ends at the limit the Inspector says so and offers **Include events beyond the axis**, which opens those sides (and polygon stretches) as before; **Close at the axis** still undoes that. The note says how many events lie beyond the axis there (often none). On a zoomed or fitted view a gate drawn past the frame stops at the frame, so how far the pointer overshoots no longer changes the gate or its count (dragging a side or vertex of an existing gate past a zoomed edge still moves it there, with its handle pinned to the border). Editing a polygon that already runs beyond the axis keeps its open stretch straight. Settings > Plots > "Gates drawn to the axis" > "Include events beyond the axis (FlowJo style)" restores the automatic behaviour.
- Questions such as "Save changes?" open with focus on their default answer (Save), not the first button ("Don't save"), and Tab stays inside them.

Release
- The macOS and Windows desktop builds work again: two analysis files differing only in capital letters (`Differential.tsx`, `differential.ts`) broke the build on case-insensitive file systems since 0.7.12.

Layout
- **Sample ticks are reliable** (#61): every click on a sample in the sidebar's Samples list (box or name) flips it, and the tick shown is always the one used. Shift+click sets the run from the last sample clicked to that sample's state, never samples outside it. Ticks belong to the layout they were made in, and dragging a population onto the page plots exactly the ticked samples shown, in list order (it could add samples ticked in another layout).
- **Shorter sample names on the pages** (#62): under Page and style, "Drop the prefix all samples share" leaves out the start every sample of the layout has in common (cut at _ - . or a space, e.g. `20251218_ExperimentX-Project-SpinZ_`), and "Remove from sample names" takes typed text out wherever it appears. Applies to plot titles, `{sample}` in text and overlay legends, with a preview of the first names; file names of exports stay whole.
- Long sample names in the Layout editor's lists (sample ticks, sample picker, page thumbnails) are shortened in the middle, so names that differ only at the end stay apart, and follow the page's name trimming. Arrow keys move through the sample ticks. Plots added for ticked samples are titled with the sample and the population (`{sample} · {population}`; `{population}` is a new title token).

## 0.7.16

- **For research use only.** The About page, the README and the installer say so: FlowState is not a medical device.
- **QC: a sample that needs a look says what to do.** When 5% or more of a sample's events are flagged, the report explains that nothing has been removed and offers to open the sample against Time in Gating, at the root, on a channel that drifted or the first marker, so a clog, bubble or pause can be gated out by hand. Clicking a flagged stretch in the flow-rate or drift charts opens the same plot.

## 0.7.15

Layout
- **Rotate** any item (plots, overlays, text, tables, charts, arrows): drag the round handle above a selected item (Shift: 15° steps; it snaps near 45° multiples), or use Rotate ° and the quarter-turn buttons in the Inspector (also for several items at once). Resizing a turned item follows its own axes. Rotation is drawn in the preview, SVG, PNG and PDF, and PNG cropping covers the turned item.
- **Arrows and lines:** pick Arrow or Line under Add to page, then drag on the page from where it starts to where it ends (Shift: 15° steps, Esc cancels). In the Inspector: arrow at the end, the start, both ends or none, thickness, dashed, colour. Drag its end handles to change the length.
- **One row / One column / Custom** next to Tidy: Custom asks for rows and columns and arranges the plots in that grid, row by row, with a preview and a message when the grid is too small. One row and One column line the selected plots up in a single row or column, all the same size and as large as fits below the headings (nothing selected: every plot on the page). One undo step; the page is then no longer re-tiled automatically when more is added.
- **Plot title** can be turned off on a plot (and as a page default), like the axis titles and tick labels.
- The Populations and Samples lists are aligned to the left, and each has a bar under it: drag to resize (arrow keys work, double-click returns to automatic). The size is remembered.

## 0.7.14

Layout
- **Several samples on one page:** tick samples under Populations in the Layout sidebar (Shift+click ticks a run, All and None), then click or drag a population: one plot per ticked sample is added side by side, each titled with its sample's name. **Overlay** next to a population puts that population from every ticked sample on one plot.
- **Pages:** Shift+click picks a run of pages, Ctrl/Cmd+click adds or removes one, Shift+arrows extend the pick. Drag moves the picked pages together; the right-click menu and Delete duplicate or delete them as one undo step.
- Clicking a population in the sidebar adds its plot (it was drag only).

## 0.7.13

Gating
- **Channel mapping:** when a gate uses a parameter a sample does not have (a panel that puts CD3 on BUV395-A instead of APC-H7), the plot and the Inspector say so and offer "Use BUV395-A (CD3)", matched by marker name, or **Map channels…** for this sample or every sample of the group. The mapping is saved with the project, listed in the sample's Inspector in Workspace, and undoable. Tables, charts, Layout figures and exports use the mapped channel, and clustering and other analyses can use a marker that each sample has on a different channel. A warning appears when the mapped channel's range or scale differs a lot from the gate's, or when it carries a different marker; two parameters cannot be mapped onto one channel. Plots made while looking at a mapped sample keep the group's own parameter names, and the Inspector says when an edited gate is shared by other samples.
- A missing parameter is named: "This sample has no parameter 'X'" in the tree, plot, Inspector and table cell (it showed 0 events).
- Double-click closes a polygon; a hint on the plot says how to finish while drawing. Clicks on the axis strip add a vertex at the frame.
- "Close at the axis" keeps the corner of a gate drawn into a corner of the plot (it lost a vertex), and a gate open on two sides shows a marker on each.
- Quadrant populations are named by marker (CD4+ CD8−), not by the long channel names.
- Gating opens with one large plot. The single plot has a header naming its population.
- Gate edges and vertices can be typed beyond the parameter's range, up to half its width either side (for example −117 on an axis that starts at −110.9, or above the top of the scale to keep saturated events); a value outside that is refused with the accepted range. Quickly typed vertex values are no longer lost, and a tool key pressed right after drawing picks the tool instead of typing into the new gate's name.
- The Y-axis scale badge is no longer cut off; layout gate labels keep clear of the plot edge.

Analysis
- Differential abundance: the binomial GLMM's p values now use the standard errors of `summary(glmer)` and agree with R on unbalanced designs too. The GLMM is the default only with at least 3 samples per level (with fewer it cannot estimate the sample-to-sample variation, and its p values would be far too small); otherwise a t test is used and the text says why. A cluster found in one condition only gets a rank test and a note. Both level lists offer every level (picking the other side's swaps them), and changing Measure keeps the chosen test.
- The model is fitted in steps with progress, so a run with many clusters no longer freezes the window.
- Retry and Re-run check the memory first and offer a size that fits. A run waiting for another says so.
- Merged clusters are labelled with their ids (MC2+3); clusters without a phenotype name still get a label.
- The suggested number of events is the largest that fits; the memory limit is the same figure everywhere.
- With fewer than 3 complete pairs but at least 3 samples per level, the comparison is made unpaired (GLMM) and the text says so.
- Charts: Tukey's statistic column is labelled q (positive); with two groups Tukey and Dunnett say they use Welch's t test, and the setting stays visible.

Tables
- A column that fails for one sample shows "—" in that cell only, with the reason; the rest of the row keeps its values.
- Robust CV uses the percentiles of its definition (15.87 and 84.13).
- CSV files have no byte-order mark, no footnote rows and LF line endings (only "CSV for Excel" keeps the mark and CRLF); file names no longer contain "%". Footnotes can be saved as a separate text file.
- **CSV for LIMS:** one header row of plain ASCII names, values rounded as in the table.
- **Absolute counts (cells/µL)** from a beads gate, with beads per test and volume taken from the sample tags `beads_per_test` and `volume_ul`.
- "Create counts and % parent table" uses a group that has gates. A "QC flag" column can be added.

Workspace and projects
- "Tag column" is now **Add column…**, and needs no selection.
- The Move to group dialog explains that each group has its own gates. A sample table that changes existing values says how many. A binary file given as a sample table is recognised.
- New project clears the previous FlowJo check panel; a failed import says so and can be dismissed with Escape.
- Saving shows where it is saving and "saved" beside the project name; a first save is named after the project, group or first sample instead of "Untitled".
- A project with a cut-off data file says so when it opens; an import interrupted by closing the tab is reported on the next start; gates with no geometry are removed with a note.
- Compensation speaks of the "spillover matrix from the file"; its grids scroll visibly and labels no longer overlap values. The Workspace table keeps the Compensation column visible and shows the Cytometer column on narrower windows.

Layout and presets
- **One PDF per sample** (zip), each page with a header: sample, file, acquisition date, export date, operator, preset, QC flag and the count and % of every gate.
- Applying a gating preset no longer moves gates to the data unless asked; saving one says which sample-specific edits it leaves out.
- QC says "flagged" (events are never deleted).

Interface
- "Skip to navigation" and "Skip to main content" as the first keyboard stops; clearer checkboxes in the high-contrast theme.
- The memory readout shows MB below 1 GB and two decimals above.

Documentation
- Tutorials updated to the app: Live gate coordinates, duplicate names, the NK p value, Add column…, the differential defaults; the differential abundance screenshot is regenerated.

## 0.7.12

Analysis
- **Differential analysis** now uses the methods of diffcyt and CATALYST: a binomial mixed model (GLMM) for abundance and a limma-style moderated t test for marker state, with the earlier t and rank tests still offered. Results were checked against R on the BCR-XL data set. The settings are saved with the project, pairing keys that cannot pair samples are left out of the list, and the CSV has every column of the table.
- Cluster names (from the cluster gates) appear on the heatmap, bars, legend and FlowSOM tree. A selected cluster shows a "Showing cluster N · clear" chip, and the selection clears when the run changes. Merged clusters are no longer called near-empty. The population tree marks which run each cluster gate came from.
- The embedding plot can be coloured by sample or by any sample tag (for example Condition), with a legend.
- The heatmap keeps its options after a merge or a new run.
- Large runs: FlowSOM on 5 million events with 40 parameters now finishes in the browser (it ran out of memory before). A run that would need more memory than the browser engine has is stopped before it starts, with a suggested number of events. If the engine does run out of memory, it says so, restarts and reloads the samples, so other runs keep working. Time estimates now include reading and labelling the events, and the time left counts down through labelling. The memory readout includes the analysis that is running.

Gating
- A polygon with a vertex on the plot frame now shows its open side in the plot (a dashed line with an arrow), and the Inspector has a **Close at the axis** button.- Very small percentages show as, for example, 0.0047% instead of 0.00%.
- A marker that runs past the zoomed view looks different from one that is open to infinity.
- The undo message no longer catches clicks on the plot under it (a polygon vertex clicked near the bottom of the plot could be lost). The Samples list is taller, and group names are no longer in capitals.
- A gate tree is not moved onto a group whose samples lack the channels it uses.

Workspace
- Importing a sample table re-sorts samples into the groups whose keyword rules they now match, in the same undo step. The default group explains what it holds and is dimmed when empty.
- Tag columns stay visible, the PARAMS column counts measured parameters only, and table headers and compensation labels are no longer cut off.
- Opening a project whose data files are missing names the samples and offers "Import files…"; Gating keeps the sample list and population tree and marks the sample "data missing". A project with no sample list says so, and the "with repairs" message gives the first repair.

Layout
- Tables list every population (not just the first eight), with All and None buttons, and are no longer cut off in pictures and exports.

Interface
- The status bar fits at 1024 and 1280 px while importing. Messages from the previous project are cleared when another is opened, and messages no longer cover the Getting started card. The project menu shows its shortcuts, the memory dialog says how many files will load, and the memory readout shows "(over)" when you chose to load more than the budget.
- The Welcome back question no longer appears together with a toast saying the session was restored.

## 0.7.11

Layout
- Copying plots, charts, tables or text in the Layout editor (Ctrl+C, Cut, the Copy button or the right-click menu) now also puts a picture of the selected items on the system clipboard, so they paste into PowerPoint, Word or an e-mail as an image (cropped to the selection, drawn for the sample on show). Pasting inside FlowState still works as before.

Gating
- A gate touching the edge of an axis no longer turns into an unbounded gate. For every gate type (rectangle, range, polygon, magnetic), a side or vertex opens "to infinity" only when it is dragged to the plot frame or past it, where the frame reaches the end of the scale; being on or near the axis line (0 on FSC/SSC, or close to it) leaves it exactly where it is. 0.7.10 changed this for polygons only. Gates made earlier that were already open stay open: drag the side in to give it a value again.

## 0.7.10

Gating
- A polygon is no longer opened into an endless strip just because a vertex is near an axis. A gate around lymphocytes on FSC against SSC hugs the axes and used to get a long strip running off the plot (the events beyond the axis were included). Now only a vertex placed on the plot frame, outside the axis, opens that stretch beyond the axis; vertices near or on the axis lines stay where you put them.

Projects
- A **project menu** in the status bar (click the project name): New project, Open project…, Open recent…, Save project, Save project as…. New project asks to save first when there is anything unsaved, which is where the save location is chosen.
- On start, with a session from last time, a **Welcome back** question: continue it, start a new project, open a file or open a recent project. "Always continue where I left off" (and Settings > When FlowState starts) goes back to the old behaviour.

## 0.7.9

Analysis
- **Differential analysis** in the results of every clustering run (FlowSOM, k-means, PhenoGraph): compare two levels of a tag, keyword or group, optionally paired (for example by patient). Abundance: the percentage of each sample's events in each cluster. State: the median of a marker in each cluster (markers the clustering did not use by default; barcode, DNA and acquisition channels are left out). Paired or Welch t-test, or Wilcoxon or Mann-Whitney; Benjamini-Hochberg adjusted p values over all rows; rows carry the names of the cluster gates; click a column to sort, click a row to select the cluster; a warning when fewer than 3 pairs back a row; CSV export with a descriptive file name.
- The embedding plot (PCA, UMAP, t-SNE, clusters) is square, not stretched to the window. Drag the handle under it (or press Up and Down when it is focused) to resize it, and drag the divider between the plot and the results panel; double-click resets, sizes are remembered. The plot keeps a minimum width however wide the panel is.

Gating
- **Apply to all groups:** gate context menu, and More > "Apply selected gates to all groups". Copies the selected gates with the gates above and below them (boolean gates bring the gates they combine, quadrants come together) to every other group with the channels, replaces the same gate where it exists, and renames cluster gates to match. One undo step.
- The Samples list shows one collapsible header per workspace group (folding is remembered), can be resized, follows the current sample, moves with the Up and Down keys, and the next and previous sample shortcuts follow the grouped order.
- Groups made from a keyword rule now start with a copy of the gate tree (they started empty).
- Gate outlines are thicker with a thin halo (from 0.7.8).

Workspace
- Sample table: the delimiter is found from every line, a File column wins over a Name column to its left, paths and exact-case names are matched, empty cells no longer erase tags, repeated rows are reported, and a column "patient" fills the existing tag "Patient".

Interface
- Status bar: memory readout. In a browser it estimates what the loaded data takes in the engine (files being imported count while they load); in the desktop app it shows measured RAM (the app and its window) and CPU, and rates pressure by the memory taken on the whole computer. The bar turns amber and red as memory fills; it gives way to other items in a narrow window. "Autosaved" is no longer announced to screen readers every few seconds.
- Tooltips no longer run off the bottom of the window. On a small window the Getting started card moves into the page instead of covering "Try with sample data".
- Arrow keys on a panel divider move it in the direction of the key. The charts' "Paired by" lists no longer show per-channel keywords.

Documentation
- The mass cytometry tutorial now reproduces the published analysis of this data set (Nowicka et al. 2017) step by step and compares the FlowState results with the paper's.

## 0.7.8

Gating
- Gate outlines are thicker (unselected 2.4, selected 3.2) and have a thin halo in the plot colour, so they stay visible over dense events in the Slate (light) theme.
- The Samples list lists the workspace groups: one collapsible header per group with its sample count (hover for how gates are shared). A gate drawn on one sample applies to every sample of its group; "Edit for this sample only" makes an exception.

Analysis
- The embedding plot can be resized: drag the handle under it (or use the Up and Down arrow keys when it is focused) to change its height, and drag the divider between the plot and the results panel to change the panel width. Double-click resets; both sizes are remembered.

Interface
- Arrow keys on a panel divider now move the divider in the direction of the key.

## 0.7.7

Sample data
- **Try with sample data** loads the two tutorial data sets in two groups: `conventional_facs` (8-colour intracellular cytokine staining, 3 files) and `cytof` (BCR-XL stimulation of PBMCs, 16 files, with Condition and Patient tags). The desktop installer and the web build carry the files.

Workspace
- **Sample table…** adds tags to samples from a CSV or TSV file with one row per sample, matched by file name; the new tags show as columns and work in group rules. One undo step.

Files
- FCS files whose header gives a TEXT end that overlaps the first data byte (the original CyTOF acquisition software writes these) are read; they were refused with "Keyword has no value".

Installer and documentation
- The Windows installer installs for the current user without administrator rights, has branded installer images, a publisher name and a description. How to get a trusted signature, which removes the SmartScreen prompt, is in `docs/engineering/windows-signing.md`; `scripts/sign-windows.sh` signs a build once a certificate exists.
- New README and About text; the repository description is updated.
- The mass cytometry tutorial now starts from the original FCS files, with cleanup gating, a sample table and every step in the app.

## 0.7.6

Tutorials
- Two step-by-step tutorials with public data, every number from a real run: conventional flow cytometry (8-colour intracellular cytokine staining, FlowKit data, with a check against the FlowJo workspace) in `docs/guide/tutorial-facs-ics.md`, and mass cytometry (Bodenmiller BCR-XL, 16 PBMC samples, FlowSOM, UMAP and paired tests) in `docs/guide/tutorial-cytof-bcrxl.md`. `scripts/fetch-demo-data.sh` fetches the data; each release carries it as `flowstate-demo-data.zip`.

Mass cytometry
- Mass channels named with the metal tag in brackets (`pS6(Yb172)Dd`, `CD3(110:114)Dd`, as HDCytoData and CATALYST write them) or mass first (`141Pr_CD3`) are recognised as mass channels, and every marker channel of a file whose `$CYT` is CyTOF, Helios or Hyperion is too. They get arcsinh with cofactor 5 by default in plots and in the Analysis forms (it was Logicle, and cofactor 150 in the forms).

Analysis
- A new run starts with the samples of every group that shares the current group's panel (for example Stim and Unstim), not the current group alone. Compensation controls stay out.
- After a reload or reopening a project, populations made from clusters say "computing…" (tree) or leave the cell empty with "Waiting for FlowSOM 1" (tables, charts, exports) until their run is recomputed, instead of showing 0. Runs that gates depend on are recomputed first.

Gating
- The parameter picker ranks whole words first: typing `CD4` and Enter picks CD4, not CD45.
- "Save gating strategy…" is now "Save as gating preset…", so it is not confused with the Layout's gating strategy page.

Layout and charts
- Adding an item to a page never moves or resizes items placed or sized by hand; a page nobody has arranged still re-tiles when full, and **Tidy** re-arranges on request (and makes the page automatic again).
- Chart text is never cut short: long axis titles wrap onto up to three lines, group labels and legend names shrink to fit, in the preview and every export. A Y label shows in the preview while you type it.

Workspace and import
- Keyword and tag columns of the sample table are saved with the project and survive a reload; adding or removing one is an undo step.
- FlowJo import verification: the summary takes the free height and its table fits the panel (long file names are shortened, paths wrap at a slash), "Details" under a warning opens the full text, and the CSV uses the same words as the badges (exact, differs slightly, differs, no FlowJo count).
- Compensation: a matrix file whose detector names are on a `#` comment line (FlowKit, numpy) is read by name, not by position. An 8 × 8 matrix fits beside the pair plot at 1440 px.
- Tables: a new table takes every group that has its populations even when an empty group (left behind by a keyword rule) exists.

## 0.7.5

Brand
- New artwork: the Oxford skyline, the cell stream through the laser and the gated plot, now drawn on the Graphite charcoal with the theme's cyan, and a FlowState wordmark whose w flows into the S. The rail tile, favicons, touch icon and desktop installer icons are cut from it (`brand/make-assets.py`); the previous illustration is kept as `brand/logo-previous.png`.

Shell
- The command palette (Ctrl+K) sits above the Workspace sample table: its sticky header row and the Name and Status columns no longer show through the palette's input and list.

Tables
- Rows can be selected: click a row, Shift+click for a range, Ctrl+click to add one, Ctrl+A for every row (Esc clears). The toolbar says how many are selected. Ctrl+A no longer highlights the page's text; a text field keeps its own select-all.
- Ctrl+C with rows selected copies them as tab-separated text with the header line (highlighted text is still copied as text).
- Column widths: drag a header's right edge to resize the column (the handle is focusable: arrow keys, Shift for 40 px steps; double-click resets). Widths are remembered per table in the browser.

## 0.7.4

Charts
- Tukey HSD and Dunnett rows have a simultaneous 95 % CI of the difference (studentized-range and multivariate-t critical values found by numerical inversion), checked against scipy.
- Two-way ANOVA: "Pair samples by" lists "Two-way with <keyword>": the groups are factor 1, the keyword factor 2. The statistics table gets the two main effects and the interaction (type II sums of squares, F, df, p, partial eta-squared); no replicates in the cells leaves the interaction out with a note.
- Sidak is offered next to Benjamini-Hochberg, Holm, Tukey and Dunnett.
- Normality: the summary table has a Shapiro-Wilk p per group, and a note suggests the rank tests when a group has p < 0.05 under the parametric test.
- Editing a keyword value (Stim to Treated on the same samples) keeps the group's place in a manual group order, and its colour, control and normalisation.
- At 1280 x 720 the chart settings take two rows: Data and Statistics one row each, the Figure fold on the Statistics row. Panels, error bars and mean overlay moved into Figure; the help button moved to the top row; controls size to their choice; control outlines are at least 3:1 and disabled buttons stay readable; paired-plot join lines are darker.
- SVG export: "Embed font" (default on) and "Transparent background" (default off) under Figure.

Tables
- Verified in the browser that the "Computing n-1/n" table no longer sticks in the tester's flow (12 files, group, gates, Save preset, Apply preset, create the table at once): 10 of 10 runs complete, also with no settling time.

Groups and gating
- Moving samples to a group without gates (the move dialog, the row menu, drag and drop, "New group from a rule") gives that group a copy of the source group's gate tree with the moved samples' tailored gates, and the toast says "Copied 12 gates to <group>". When the destination has a different tree the move dialog asks "Keep <group>'s gates" or "Replace with <source>'s gates". One undo step; a group left without samples shows "(no samples)" and keeps its gates.
- Applying a gating preset whose gates already exist in the group (same names under the same parent) warns "These gates already exist in <group>: Cells, Singlets, ..." with Replace them (default, one undo step), Add as copies and Cancel.
- Polygon tool: a vertex clicked outside the plot frame lands on the frame edge (open-ended when that edge is the full extent, with the usual hint); no click is ignored.

Autosave
- Each edit is also stored synchronously (a drag or typing run at most every 150 ms), so a rename made right before the tab or browser is closed or killed is there on reopening; the pagehide / visibilitychange / beforeunload flush stays.

Layout
- A Table item grows downward when rows are added (while the page has room); when it is too small its last line says "+3 rows not shown" and the inspector says so with "Fit height to rows" next to Font size. The screen, PNG, SVG and PDF draw the same.
- Strategy page: plot titles that are wider than their plot shrink a little, then end in an ellipsis (full text as tooltip) instead of running into the next title. Chart brackets stand clear of the top gridline.

Export
- PDF export is about half the time or less: raster layers (density, dots) stay as pixels and go into the file deflated, instead of being encoded to PNG and decoded again in script; each page is added as soon as it is drawn. 2 pages of one sample 3.0 s to 1.2 s, 4 samples 9.8 s to 3.0 s (1 CPU, 300 ppi); files are smaller (0.51 to 0.34 MB, 1.9 to 1.2 MB). Density plots with circle markers are drawn into pixels (anti-aliased, centres at whole pixels) instead of as canvas paths.
- Tables: values in CSV/TSV/Prism files with Decimals Auto carry 15 significant digits (90.45299999999999 is written 90.453); Prism files follow the Decimals setting.

Tables and charts
- A new chart plots the first statistic column that is not a count (else the first column). The table list says which groups a table spans ("3 groups . 12 samples").
- Group by lists keywords you added and keywords with 2 to 20 distinct values; the rest are under "All keywords..." with a search.
- Statistics with n = 2 per group show "n = 2 per group: p values are unreliable" above the table.

Shell
- Rail buttons are named as they read: Tables, Layout, Analysis, QC, Compensate (the tooltips keep the long names).

## 0.7.3

Theme and layout
- A fresh profile follows the system colour scheme (Match system); a saved choice is kept.
- Faint text is darker in Slate (4.5:1 on the page) and lighter in Graphite; hints and section headings use the muted text colour. Green status text is darker in Slate.
- Toasts are centred above the status bar (above the gating stats strip while Gating is open), never over the left panel buttons.
- Toolbars wrap instead of running under the inspector (Workspace, Layout, Gating, Tables, Analysis); sample selects have a maximum width and an ellipsis, with the full name in the tooltip.
- The Analysis form's Run bar sticks to the bottom of the scrolling view; nothing hides under it.
- The bottom rail group (Help, Settings, About) highlights like the top group. The focus frame around the main region and the accent lines on the first workspace row are gone (a neutral ring shows keyboard focus on a row).
- Compensation matrix cells use four visible heat steps (accent for positive, warning for negative) on both themes.
- Multi-selected gates get a dashed accent outline on the plot.
- 2x2 gating plots fill their cells; chart axis text is at least 10 px in the muted colour.
- Smaller marks: the rail tile, the Settings header and the favicon use a crop of the artwork without the wordmark (a dedicated mark is still to come); About keeps the full image.

Charts
- Pairing is checked: a pair key must name exactly one sample in every group. A key that names several ("Pairing by Donor is not one-to-one: D1 has 2 Stim samples; d5 has no Ctrl") or none stops the paired test, shows the message on the chart and lists the samples left out; a sample is never used twice. "Average replicates per key" is the explicit alternative (n = number of keys).
- Figure size: charts have a size in mm (default 90 x 60; single column 85 mm, double column 180 mm, custom) and a base text size in pt (default 8). The preview is the exported drawing scaled to fit, SVG is written in mm, PDF at that size, PNG at 300 or 600 dpi; an export no longer depends on the window. Chart items on layout pages keep the chart's text size.
- Statistics table: df, 95 % CI of the difference (t for Welch and paired t, Hodges-Lehmann for Mann-Whitney and Wilcoxon), effect size (Hedges g, rank-biserial r, eta-squared, epsilon-squared, Kendall's W) and the adjusted p always; Copy stats table writes full precision. Brackets can show stars, the p value or both, hide ns, and show chosen pairs.
- New tests: repeated-measures ANOVA with Greenhouse-Geisser epsilon and Friedman for paired designs with three or more groups; Tukey HSD and Dunnett (against a chosen control) as adjustments. All checked against scipy (46 reference cases).
- Small and degenerate data: groups with n < 2 are left out of the tests with a note (no "n/a" brackets), all-equal values give p = 1 with a note, a violin needs n >= 4 (else a box), more than 10 groups draw significant brackets only, a Wilcoxon test needs 2 pairs.
- New: Paired (before/after) chart with lines joining a donor's dots; several columns on one axis ("Grouped on one axis"); "Normalise to" a group (fold change or difference); axis range, gridlines, legend, per-group colour and marker, per-chart palette, mean +/- SD or SEM on strip plots; a "Y label" next to the figure (default "CD25+ (% of parent)", "Median FI of CD69 in CD4+").
- Group order is stored by group id (or keyword value), so renaming a group keeps its place. Escape closes the Columns and Group order popovers, one is open at a time, and both have a caret. "Paired by: Donor" is capitalised; tests say "(two-sided)".
- Data, Statistics and Figure settings are folded sections (Figure closed): at 1280 x 720 the settings take three short rows and the chart is at least 420 px tall. Box fills are 25 % with a darker outline (sky blue and yellow keep 3:1 against white). A sample with no value is named in the figure ("1 sample has no value (ctrl_d3)") and left out of n and the tests. A log chart with only zeros says so instead of "n=0".

Workspace
- Importing shows a row per file in the sample table with a progress bar (Waiting / Reading); the previous import summary is replaced while a new import runs; Getting started stays hidden during an import.
- A file imported while a group is selected goes to the group whose keyword rule it matches, ahead of the selected group (a folder dropped as a group still keeps its files); the import summary lists where each file went.
- Workspace table: a long sample name is capped at 40 % of the table (ellipsis, full name in the tooltip) so Group and the other columns keep their minimum widths.

Tables
- A new table takes the rows of every group that shares its gate tree (all groups when they all do); "Rows from groups" narrows it. "Find column" in the Add column bar adds a column from words ("cd25 parent", "b count", "median cd69"; Enter adds the first match; focus it empty for the common statistics). The Add several picker has a search field and Common statistics buttons (% of parent, Count, Median).
- Copy as TSV and CSV export write full precision when Decimals is Auto (the 4-digit rounding is for the screen only); a fixed Decimals still applies to files.
- Deleting a table that has charts asks first ("Delete table and its 2 charts? Ctrl+Z restores them"); a layout chart item whose table was deleted says "Chart's table was deleted".

Fixes
- Tables: a table could stay at "Computing 11/12..." with one blank row (a job still running for an earlier plan was skipped by the new plan, so its result never reached the table). Running jobs are now shared between plans, failed jobs are retried, "Computing n/m" always reaches m or names the sample that failed with a Retry, and cells without values are listed in `missing` so charts report them.
- Escape closes the axis parameter popover and returns focus to the axis button; Ctrl and Meta shortcuts typed in its search field are no longer swallowed.
- Keyboard shortcut sheet: key caps keep their own size, the list has a visible scrollbar, and spacing under the header is fixed.
- Menus no longer end in a dangling separator; items without an icon align with the others. "Edit gates for this sample only" no longer wraps; the left panel footer buttons stay on one line.
- Save gating strategy: the Name field's focus ring is no longer clipped.
- Tables: no lone separator in the Add column toolbar; the Prism select fits its panel. Workspace inspector: the Group row wraps cleanly. Settings theme cards are evenly spaced and aligned. Layout templates keep at least 12 characters of the name. Merge-cluster messages use neutral text on a tinted panel.

## 0.7.2

Layout
- Charts as layout items: **Add to page > Chart** puts a saved chart (Tables > Charts) on a page. It is drawn with the layout's fonts and exported to PDF, SVG and PNG as on screen, once per page. The inspector has a chart picker, the box and a title switch. A deleted chart leaves a "Chart was deleted" note and is skipped by exports (with a note in the summary). Undo, redo and save work as for other items.

Charts
- Group order: a **Group order** control (up and down buttons) in the chart toolbar sets the order of the groups; saved with the chart. Brackets and the statistics table follow it.
- Log-scale charts show values at or below 0 as hollow markers at the axis floor with a count ("2 values <= 0 shown at the floor") instead of hiding them.

Gating
- Contour options belong to the plot: they are saved in the project, undoable, and shown in the inspector only while the active plot is a contour plot.
- Shift+click on a gate in the plot adds it to (or removes it from) the selection. Ctrl+C copies every selected gate with its children and Ctrl+V pastes them as a set under one parent, in one undo step. The tree keeps Ctrl+click and Shift+click for choosing several populations; Ctrl+C copies those too.

Dialogs
- Resizable dialogs also have handles on the right and bottom edges (same limits and remembered size as the corner grip).

Theme
- The two FlowState themes are now Graphite (neutral dark) and Slate (cool neutral light). Stored preferences keep working. One restrained accent colour; clear layering (rail and status bar sunken, panels, then cards and dialogs raised); no glows; selected rows use a quiet selection tint instead of the accent.
- New tokens --fs-selection and --fs-accent-hover; contrast checks for both themes are part of the unit tests. The theme rules are in docs/design/theme.md.

## 0.7.1

Layout
- Dialogs: the "Gating strategy" dialog has a fixed width (640 px at most, 92% of the window) and never scrolls sideways; long sample, group and population names are shortened in the middle with the full name in the tooltip.
- Every dialog can be resized from a grip at its bottom-right corner (arrow keys on the grip resize by 16 px, double-click resets). The size is remembered per dialog. Confirmation dialogs stay fixed.
- New layouts draw points at 2.5 pt (was 0.7). Saved layouts keep the point size they stored.
- The "Legacy rainbow" colour map is gone from Settings, the layout style, the plot inspector and the exports; projects and settings that used it show FlowState.
- Contour plots have options, per plot and as page defaults in the layout editor, and in the Gating inspector: number of levels (3-20), smoothing (0-4 bins), outliers as dots below the lowest level, line width, line colour (one colour or by level along the colour map) and filled contours. PDF, SVG and PNG exports match the screen.

Charts
- Tables has a Charts tab: box, bar (mean with SD or SEM), strip and violin charts of table columns (several columns = several panels), grouped by group, an FCS keyword or a tag, with the samples drawn as points. Axes start at 0 for percentages and counts; log scale option.
- Optional statistics: Welch t-test and Mann-Whitney U for two groups; one-way ANOVA or Kruskal-Wallis with pairwise tests adjusted by Benjamini-Hochberg or Holm for more; paired t-test and Wilcoxon signed-rank when samples are paired by a keyword. Brackets (ns, *, **, ***, ****) with the p value on hover, and a table of every comparison. Tests are checked against scipy.
- Copy as PNG, Save SVG, Save PDF, Copy data (TSV) and Copy stats table. Charts are saved in the project, can be undone and are listed in the command palette. The user guide has a Charts page (docs/guide/charts.md).

Selection
- Ctrl+A or a drag no longer highlights the whole window: the application chrome (rail, tree rows, toolbars, labels, plot text, status bar) cannot be selected, while data and prose still can (table cells, stats, keyword and matrix values, inputs, dialog text, help and About, errors, toasts).
- Gating: Ctrl+A selects every gate drawn on the plot (the inspector lists them; Delete asks once and removes them in one undo step; arrow keys move them together); pressed again it selects every gate of the sample. Text fields keep their own select-all. Listed in the shortcut sheet.
- Workspace: Ctrl+A selects all samples from anywhere in the view.
- Gating plot: copy, cut and paste never reach the browser while the plot has focus; Escape clears the gate selection first, then the tool.

Scales
- Logicle is again the default scale for fluorescence channels of newly imported files (Settings > Fluorescence scale). A log axis clamps the 5-10 % of compensated events at or below zero; the "% below axis" marker stays for anyone who prefers log. Settings saved with the previous default follow the change; an explicit choice is kept, and existing samples are never re-scaled.

## 0.7.0

First hour
- The navigation rail shows a label and key beside each icon (collapse it to icons with the button at its foot; remembered). A Help entry opens the shortcut sheet with links to the user guide.
- An empty workspace shows a "Getting started" card (add data, gating, layout, export), dismissible and reopened from Help or the command palette; returning users do not see it.
- Saving always answers: "Saved <name>.flowstate", "Saved a copy to Downloads" when the browser cannot write to a chosen file, "Nothing saved" when cancelled. The status bar shows "Autosaved 12 s ago", and a reload says "Restored your last session".
- Copying a page as PNG falls back to a download with a plain message when the clipboard refuses, instead of the browser's error text.
- Layout editor: dropped or added plots never land on top of others; "Tidy" arranges plots into a grid, "2x2 plots of the population" adds a population and its children as a grid, and layouts have Save as template / Apply template (Replace or Append). PNG export crops to the content plus a margin ("PNG covers: Whole page" keeps the page).
- Polish: the rail label reads "Compensate" and fits the rail; the layout template field says "Name…"; a table added to a full page (or after "Tidy") gets at least a third of the page height and re-tiles the plots above it, and new tables are tall enough for six readable rows; toasts move to the top centre while a dialog is open so they never hide its buttons; the status bar shows the release version from the desktop config.
- A reusable axis transform tag (Lin, Log, Logicle) for the design system.

Gating and analysis
- Quadrant gates are named by phenotype ("CD4− CD8+", stain name first, channel name without "-A" otherwise); names you edit are kept when the centre or axes change.
- Histograms in Gating have an "Overlay…" menu (also "Gating: overlay samples" in the command palette): draw other samples of the group or other populations of the sample on the same axes, with a legend, per-trace colours and a scale (mode, % of events, counts). It uses the layout overlay renderer and is kept in the plot's view.
- A file with 0 events warns on import ("<name>: 0 events"), shows a warning badge in the sample table, and Gating says "This sample has no events".
- Advanced analysis: "Events in total" accepts what is typed ("20,000") and a total is shared out so small samples leave their share to the others; Run stays in view in a sticky footer and a one-line hint says why it is disabled ("Tick at least one marker.").
- The axis transform tag replaces the small scale icon on gating axes; plots label events piled off a log axis ("6.0% below axis") with a hint to try Logicle.
- Clipboard failures in Tables, the cluster heatmap and run errors save a file with a plain message. Labels: "Combine populations… (AND / OR / NOT)", "Keyword column" with the tooltip "Show a value from the FCS file header as a column", "Free-text label per sample" on Tag column.

Gating presets
- "Save gating strategy…" under the population tree saves the gates as a named preset (for example "Tregs"), kept in the app so it can be used in any project. Each channel is saved with the marker it measures (named from the file's stain names, editable).
- "Apply gating preset…" adds a preset's gates to the current group: each marker is matched to a channel of this experiment by stain name (with common aliases such as Live/Dead dyes, IL2RA for CD25), and any match can be changed or left out. Gates are moved to follow voltage or brightness differences, estimated per channel on the current sample, with a report of what moved; one undo removes it all.
- Presets can be exported to a file and imported, to share them or move them between computers.
- Brightness matching is trustworthy: the preset stores each channel's population as a histogram of asinh(raw / c) over a fixed wide window, so the estimate does not depend on the axis scale. The factor is found from the bright population of a marker channel and cross-checked against the position of its highest peak; when the two disagree by more than 20%, the shapes match poorly (below 0.8) or the factor is at the ×1/8..×8 limit, the gate is not moved and the report says "unclear: check this gate" with both numbers. Same-panel donors read "already lined up", with no noise factors.
- Changing an axis from Log to Logicle (or any other scale) and back no longer changes gate counts: bounds at the log scale's floor or top become open, and polygon vertices there go far out.
- Applying checks every sample of the group: samples lacking a mapped channel are listed with three choices: "Apply anyway" (default; those samples get 0 events in gates that need the missing channels, marked ⚠ in the population tree), move them to a new group "<group> (not gated)" (their tables and layouts follow that group), or add the gates only for this sample (new one-sample group). The report lists each sample's status. Saving records whether each channel was compensated (and the matrix); applying warns, with a link to Compensation, when this sample differs.
- Reports say why a channel was not checked ("Live has 0 events here"), use the columns Marker / Channel / Result and "match", and name why gates were left out. "Already lined up" requires a shape match of at least 0.8.
- The apply dialog preselects the preset saved or used last, adds under All events unless opened from a population's menu, fits a 1280x720 screen with a fixed footer, and shortens long names. Presets can be renamed in the list and updated from the current tree. Saving asks whether to keep the group gates or this sample's edited gates when some are tailored.
- Importing a damaged preset names the problem ("gate 'Live' refers to a missing parent", "gate 3 has no name", "gate 'CD3' has an invalid shape"); empty or duplicate markers are refused naming the channel, and channels no gate uses are ignored.
- "New gate from coordinates" no longer creates the gate twice when Enter is pressed while it is being made.

Fixed
- Analysis: a failed run keeps its settings in the form and shows the full error (selectable, with Copy) and a Retry button; Retry replaces the failed run instead of piling up another.
- FlowJo import: the warnings panel shows one readable line per kind of problem (or per sample for file notes) with the raw message under Details.
- A parameter whose values are all NaN or infinite shows "No finite values" on its axis and in the plot instead of a blank frame.
- A file with one parameter, or one parameter plus Time, opens on a histogram of that parameter; the 2-D plot types and shape tools that cannot apply are hidden. Time is no longer a default axis.
- Applying a table template offers Replace or Append (append adds the template's columns after the existing ones and numbers clashing names); the last choice is remembered.
- Cluster gates made from an analysis are named from the cluster's marker profile ("C3 CD4+ CD25+ CD127-"), or "Cluster 3" when no marker stands out; names are unique in the tree.
- Copying table text with superscripts (10³) no longer inserts a space; ASCII exports write 10^3.
- Export file names (CSV, PNG, SVG, PDF, FCS, bundles, presets) go through one helper: unsafe characters ("%", "/", "\\", ":", "*", "?", quotes) become "_", runs collapse, edges are trimmed, unicode letters stay.
- Ctrl+Z while an import is still running says so instead of "Nothing to undo".
- FlowJo quadrant gates (four rectangles with one centre) import as one quadrant gate with a movable cross; counts still match FlowJo exactly.
- The gating view shows a placeholder with "Loading <name>… 42%" while a sample is being read, with the axis pickers and toolbar disabled until it is ready.

Numbers, statistics and project files (core round 5)
- Gate boundaries are documented and stated in the gating inspector: rectangle, range and quadrant gates include the minimum and exclude the maximum (Gating-ML 2.0, exact FlowJo parity), polygons and ellipses include their outline. A Rust test on an integer grid pins every rule (rectangle 34, range 91, polygon 126, ellipse 166, quadrants 60 + 74 + 61 + 56 = 251).
- Inspector number fields commit when the typed value differs from the stored value, not from the 4-digit display (retyping a displayed bound snaps it to that round number); Ctrl/Cmd chords (Ctrl+S, Ctrl+Z) reach the app even while a field shows an error; a pasted spreadsheet row or column takes its first cell and says so ("Used the first value of the pasted text"); "1,5" and "1.234,5" still get a clear message.
- The polygon vertex editor is a two-column X / Y table that fits the inspector at 1280 and 1920 px; every field has its own accessible name ("Vertex 3 Y").
- A quadrant's inspector shows the shared centre (X, Y) once; editing it moves all four gates in one undo step.
- One biexponential default (FlowJo's 4.418540 positive decades, width -10, no negative decades) for the axis menu, the Transforms page and the preferences. The axis menu of a log axis and the Transforms page both say how many events a log scale clamps ("6.0% of events below axis minimum").
- Statistics have a Space choice per column ("data" or "scale (as displayed)", default data; the header says "(scale)"; the long CSV has a space column) and per Gating stats-strip entry. The geometric mean says what it is taken over: header tooltip and a table footnote "of events > 0 (n = 1,234,567, 94.9 %)", a cell tooltip when more than 1 % of the events are left out, and a note in CSV and Prism exports. CV (100 x sample SD / |mean|) and robust CV (100 x 0.5 x (P84 - P16) / |median|) are described in the table's statistics help.
- Population CSV export writes every value with nine significant digits (exact for f32) and Time in seconds from $TIMESTEP under "Time (s)"; "Export selected population as CSV (Time as ticks)" keeps the raw ticks. FCS export is unchanged.
- Gating presets saved or applied in a project are saved inside it (project.json) and merged into the library when it is opened: the same id is skipped, the same name with a different id comes in as "<name> (from <project>)".

## 0.6.2

Correctness
- Gates open to infinity only at the axis's true limit (or when released beyond it), never at the edge of a zoomed or fitted view; open sides are drawn dashed with an arrow and a hint while dragging. Polygons can be open-ended too.
- Gate coordinate fields show the plain number when editing, parse safely and refuse values outside the axis or a minimum above the maximum.
- Child plots are fitted only on linear axes (including negatives for embeddings) and over all samples of the group, so samples stay comparable.
- Undo is paused while an analysis is computing; deleting a gate with children asks first; destructive confirmations default to Cancel.

Comparing groups
- Tables, layouts and overlays find populations by their path in each sample's group, so Unstim and Stim can be compared in one table, Prism file, overlay or figure. Tables and layouts can cover several or all groups; changing a table's group keeps its columns.
- Tables: add many columns at once, table templates, % of grandparent, % of any ancestor, ratio and formula columns, unique short names for same-named gates, Prism export grouped by condition.
- Layout opens on the sample being gated; the gating strategy dialog has a sample picker; overlays take up to 24 series.

Compensation and workspace
- "Apply to groups…" for a matrix computed from controls, in one step without extra copies; Override shows how many samples use the matrix; Import adds the matrix at once.
- Groups from keyword rules (also applied to later imports), "Move to group…" from menus and the M key, and groups marked as compensation controls (left out of analyses and all-sample exports).

Analysis
- Analysis results are saved in the project file: reopening shows them at once and cluster gates have their counts immediately.
- Cluster gates are created under the run's population in every group it covered; the run form defaults to the current group, has a population for all samples and "same samples as last run".

Robustness
- Project files are checked when opened: damage is repaired and reported or the file is refused, and the current project is never lost. Damaged autosaves are set aside, and a recovery screen replaces a blank page.
- Projects from a newer FlowState are refused with a clear message.
- Analyses work offline once the app has loaded, or fail at once with a clear message.
- FCS files whose header does not match their data are refused; truncated files, NaN/Inf values and odd headers get clear messages.
- Narrow windows and browser zoom: side panels collapse to overlays so gating works at 800x600.

## 0.6.1

Safety
- Two browser tabs can no longer share and overwrite one project: a project is open in one tab at a time, a second tab starts fresh with "Open a copy here", and storage clean-up never removes another tab's data. "Open recent…" lists recoverable sessions.
- Rectangle and range gates drawn or dragged to the plot edge are open-ended on that side, as in FlowJo, so events beyond the axis are not silently dropped.
- Layout editor: clicking a plot takes keyboard focus, so Delete and Ctrl+C/V/Z act on plots, never on a page or an inspector field; deleting a page by keyboard asks first.
- Re-running an analysis is one undo step and restores the previous run and its gates if it fails or is cancelled.

Gating
- The 2x2 grid fits the window without scrolling; child plots open zoomed to their own events.
- Off-scale edge markers no longer block clicks; the population tree never cuts names or percentages; pasted gates get a unique name.
- The stats strip never shows a population's name with another population's numbers.

Layout and export
- The first plot on a page is 40% of the page width; the gating strategy dialog is a proper centred dialog and offers one page per sample from the start.
- Invalid axis limits and label sizes are refused with a message; the PDF author is saved with the project; PDF tick labels copy as "10²".
- All-samples PDF and PNG exports are in sample order; gates edited for one sample are marked (†) in tables, exports and figures.

Analysis
- MEM matches the published cytoMEM definition exactly and is computed 5x faster; MEM labels per cluster and values in heatmap cells.
- "Merge clusters" for populations split in two, with a hint when two clusters look alike.
- Progress never shows 100% before results are ready; smoother time-left estimates.
- Analysis scatter plots show off-scale events as edge markers; debarcoding pre-selects Pd channels; QC export for this sample or the whole group.

Import and memory
- Memory check per drop, calibrated on real files: one decision for the whole batch (load all, subsample every file the same way, load the first N, or cancel), and a subsample is offered even for files above the browser limit. Subsampled samples are marked in the workspace and tables.
- Files interrupted by a reload are reported; re-importing a file offers Skip, Replace or Keep both.
- FCS files and their FlowJo workspace dropped together are matched automatically; the review fits a 1280x720 screen.

Interface
- Keyboard focus returns to a sensible place after dialogs, the palette and naming; F6 focuses the plot; the shortcut sheet lists every key.
- Undo shows "Undid: …" with a Redo button; shortcuts are paused while a dialog is open; deletions are confirmed in an app dialog.
- Thousands separators everywhere; percentages with 2 decimals in tables; "All groups" is now "Every sample".

## 0.6.0

Gating
- The gating view opens as a 2x2 grid (population plus its child gates); "1 plot" is remembered.
- Gates that extend past the plot keep draggable handles on the border; a gate entirely outside the view is listed in a chip that brings it back.
- Keyboard gating: focus a plot and press Enter to create a gate, arrow keys nudge it; "New gate from coordinates…" in the palette.
- Combine populations: operands shown as a tree, NOT per operand, live expression.
- Population counts in the tree are never clipped.
- Events below the axis minimum are shown as an edge marker with their percentage instead of a pile on the axis; narrow logicle widths no longer waste axis space on negatives.
- Rectangle, range and quadrant gates use min <= x < max, so quadrants partition events exactly and counts match FlowJo on tied values.

Layout editor
- Snapping is consistent at every zoom and snaps the whole selection to items, page edges, margins and centre, with equal-spacing guides; Alt disables it.
- Several selected items resize together; Shift keeps the aspect ratio.
- Copy, paste, cut and duplicate (Ctrl+C/V/X/D, right-click menu, toolbar, palette).
- One-click gating strategy page: every gate plotted on its parent in hierarchy order, sibling gates on one plot, optionally one page per sample; also from the population tree's right-click menu.
- Per-plot axis limits (e.g. 500K) and toggles for axis titles and tick labels.
- The inspector stays open and edits all selected items together.
- Gate label size 0 hides gate labels.
- "All pages as PDF (this sample)" only includes that sample's pages; "Apply to all samples" pages follow the sample order.

Export
- PDF and SVG embed their fonts (text stays selectable); plot images are at least 300 ppi.
- Quadrant and gate labels keep their size, avoid the data and have a light halo.
- No bright bands or contour rings from off-scale events; histogram Y scale options (% of max, count, % of total).

Tables
- Decimals setting (Auto or 0-6) used by the grid and every export; layout tables use it too.
- Export headers match the grid; options for full population paths and ASCII-only text.
- Prism export: one grouped table per statistic; Long CSV keeps the real statistic name.
- The tables list can be collapsed.

Analysis and QC
- Deleting or re-running an analysis lists and removes the gates that depend on it, in one undo step.
- Embedding axes include negative values; MEM is computed on an asinh scale.
- PhenoGraph, t-SNE and UMAP report progress by stage; run forms validate their fields.
- QC drift flags name the responsible channel and ignore single-bin noise.

Import, memory and storage
- FCS files are streamed into the engine: memory use is about a third of before, and reloads are about three times faster.
- Large files ask first, with an option to load a subsample; the status bar shows which sample is loading after a reload.
- Workspace import checks each FCS file's event count, name and date against the workspace; a .wsp given to "Import FCS files" opens the workspace review.
- Free storage reports what it freed; samples with their own gate versions show a badge and can be reverted.
- Large files (gigabytes), per-tab projects and autosave slots, storage clean-up across tabs.

Interface
- Contrast meets WCAG AA in every theme; palette commands for all views and a keyboard shortcut sheet (?); "Undid: …" feedback; dialogs are centred.
- Edits made just before closing or reloading are saved.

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
- Transforms: linear, log, logicle, biexponential, arcsinh.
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
