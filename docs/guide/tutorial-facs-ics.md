# Tutorial: conventional flow cytometry, 8-colour intracellular cytokine staining

This tutorial takes three FCS files from an 8-colour intracellular cytokine staining (ICS) panel through a complete analysis in FlowState: compensation, scales, a gating hierarchy, a check against a FlowJo workspace, tables, a chart, a gating-strategy page and a saved project. Every number below comes from running these steps in the app.

You need about an hour, a computer that can open FlowState in a browser (or the desktop app) and no previous FlowState experience. If you have used FlowJo or Cytobank, the vocabulary will be familiar.

## The data

The files are the 8-colour ICS example distributed with FlowKit (<https://github.com/whitews/FlowKit>, `data/8_color_data_set`, BSD-3-Clause licence). They are three acquisitions from one donor, measured on a BD LSRII on 15 September 2017:

| File | Well | Events | Acquisition start (`$BTIM`) |
| --- | --- | --- | --- |
| `101_DEN084Y5_15_E01_008_clean.fcs` | E01 | 290,172 | 13:37:39 |
| `101_DEN084Y5_15_E03_009_clean.fcs` | E03 | 283,969 | 13:39:24 |
| `101_DEN084Y5_15_E05_010_clean.fcs` | E05 | 285,290 | 13:41:08 |

Each file has 15 parameters: forward and side scatter (area, height and width), eight fluorescence channels and `Time`. The eight fluorescence channels are the panel:

| Channel (`$PnN`) | What it detects |
| --- | --- |
| Aqua Amine FLR-A | Dead cells (amine-reactive viability dye) |
| CD3 APC-H7 FLR-A | T cells |
| CD4 PE-Cy7 FLR-A | CD4 T cells |
| CD8 PerCP-Cy55 FLR-A | CD8 T cells |
| IFNg APC FLR-A | Interferon-gamma |
| TNFa FITC FLR-A | TNF-alpha |
| IL2 BV421 FLR-A | Interleukin-2 |
| CD107a PE FLR-A | CD107a (a degranulation marker) |

The question: **what fraction of CD4 and CD8 T cells make each cytokine (or CD107a), and how does that differ between the three wells?**

The files do not say what was in each well. They contain no stimulation or sample-type keyword, and the FlowJo workspace has none either. The wells are therefore called E01, E03 and E05 in this tutorial, and we only describe what the data show: E03 has a strong cytokine response, E05 a weaker one and E01 almost none, so E01 behaves like an unstimulated control. Do not read more into it than that.

The workspace `8_color_ICS.wsp` (FlowJo 10.6.2, named "EQAPOLEP11_101_8cICS_DEN_logicle") holds the reference gating, which this tutorial follows. For the three files its gating tree is:

```
Time
  Singlets                 FSC-W x FSC-H
    aAmine-                Aqua Amine x SSC-A
      CD3+                 CD3 APC-H7 x SSC-A
        CD4+               CD4 PE-Cy7 x CD8 PerCP-Cy55
          CD107a+  IFNg+  IL2+  TNFa+     (each: CD3 APC-H7 x the cytokine)
        CD8+               CD4 PE-Cy7 x CD8 PerCP-Cy55
          CD107a+  IFNg+  IL2+  TNFa+
```

There is no separate lymphocyte gate on FSC-A and SSC-A: the viability gate on SSC-A and the CD3 gate do that job. The workspace's compensation has the same values as the matrix stored in the FCS files (FlowJo calls it "Acquisition-defined").

## What you need

- FlowState (web or desktop).
- The data set. From a checkout of the FlowState repository run `scripts/fetch-demo-data.sh`, which downloads the files into `demo/datasets/facs_ics/`. Or download the release asset `flowstate-demo-data.zip` and unzip it. You need all five files in `facs_ics`: the three `.fcs` files, `8_color_ICS.wsp` and `den_comp.csv`.

---

## Part 1. Import and look at the data

**1. Start FlowState.** The status bar at the bottom right shows "wasm engine" and a version when the analysis engine is ready. Wait for it.

**2. Import the files.** In **Workspace**, press **Import FCS files…** and select the three `.fcs` files (or drop them onto the page). A note under the table says "Imported 3 files", and the table lists them:

![The Workspace table after import](img/facs-ics/01-workspace.png)

You should see 290,172, 283,969 and 285,290 events, 15 parameters each, date 15-SEP-2017, and the COMPENSATION column showing "From file". (In a wider window, or with the Inspector closed, a Cytometer column shows LSRII.) The status bar says "3 samples · 859,431 events". All three files are in the group "All samples", which is what makes the gates in Part 4 apply to all of them at once.

> **Using "Try with sample data" instead?** On an empty Workspace that button loads these same three files as the group **conventional_facs**, together with the 16 mass cytometry files of the other tutorial in the group **cytof** (19 samples, 1,032,222 events; the Patient and Condition columns belong to the CyTOF files). Everything below works the same: wherever this tutorial says "All samples", read "conventional_facs". The default group "All samples" is still listed, empty and dimmed: it is where files go that no other group takes.

**3. Add columns for what you want to see.**

- Press **Keyword column**, type `BTIM` in the search box and pick `$BTIM`. A "START TIME" column appears. The runs are 105 and 104 seconds apart, so the wells were acquired one after another.
- Press **Add column…**, type `Well` and press Enter. A "# WELL" column appears with an empty box in every row (the `#` marks a tag column you type yourself). Type `E01`, `E03` and `E05` into the matching rows (press Enter after each). We use this tag in Part 7 to chart the three wells separately.

A new column is scrolled into view as soon as you add it. When the table is wider than the panel, a button such as "2 more columns →" says so and takes you to the rest (here COMPENSATION and STATUS).

![The workspace with the start time and Well columns](img/facs-ics/02-workspace-columns.png)

**4. Read the keywords.** Click the E03 row. The Inspector on the right lists the parameters (P1 FSC-A to P15 Time, with their type and range of 262144) and, below them, every keyword in the file. Type `SPILL` in "Search keywords" to find `$SPILLOVER`:

![The Inspector with the $SPILLOVER keyword](img/facs-ics/03-inspector-keywords.png)

Two things matter for the rest of the tutorial. First, `$SPILLOVER` begins `8,TNFa FITC FLR-A,CD8 PerCP-Cy55 FLR-A,…`: the acquisition software stored an 8 × 8 compensation matrix in each file. Second, `$TIMESTEP` is 0.01, so one unit on the Time axis is 0.01 s (each run lasts about 72 s), and `THRESHOLD` is `FSC,35000`.

## Part 2. Compensation

**5. Open the matrix.** Press **Compensate** in the left bar. The list on the left shows "All samples" (marked "from file") and under it "Spillover matrix from the file" (marked "in use"). The main area says "Data use: **Spillover matrix from the file**": FlowState uses the matrix the instrument recorded, which is the usual choice when the machine was set up with single-stain controls. The table is headed "8 × 8". The grid shows the values in percent, with rows as fluorochromes and columns as detectors; values below 0.1 % are faded.

![The spillover matrix from the file](img/facs-ics/04-compensate.png)

The largest spillovers are IFNg APC into the CD3 APC-H7 detector (17.882 %), CD8 PerCP-Cy55 into CD3 APC-H7 (8.798 %), CD4 PE-Cy7 into CD3 APC-H7 (6.001 %) and CD107a PE into CD8 PerCP-Cy55 (3.426 %). The badge "invertible" confirms that the matrix can be applied. The whole grid fits beside the pair plot; long row names are shortened, and the full name shows when you hover over it.

**6. Check the matrix on a pair plot.** Click the cell in the row "IFNg APC FLR-A" and the column "CD3 APC-H7 FLR-A" (17.882). The right-hand panel plots that pair for the sample chosen in its drop-down (we used E03):

![IFNg APC against CD3 APC-H7 for the selected cell](img/facs-ics/05-pair-acquisition.png)

Press **All plots** to see every pair of fluorescence channels at once, with the row's channel on the x axis and the column's channel on the y axis (click any small plot to select that pair), then **Single plot** to go back:

![All pairs, as an N × N grid](img/facs-ics/06-pairs-grid.png)

A good compensation shows populations lined up with the axes and no diagonal smear between the two channels.

**7. See what compensation does.** Do this once to convince yourself; the result is easy to see on the IFNg and CD3 channels.

1. In Compensate press **No compensation**.
2. Press **Gating**, then **1 plot** in the toolbar, then pick the E03 sample in the Samples list. Press `X`, type `IFNg`, press Enter; press `Y`, type `CD3`, press Enter.
3. Without compensation the IFNg-high cells trail diagonally upwards because of the 17.9 % spill into the CD3 detector:

![IFNg against CD3 with No compensation](img/facs-ics/05b-pair-gating-uncompensated.png)

4. Go back to Compensate and press **Use spillover from the file**. The same plot now shows IFNg-positive cells spread horizontally at the same CD3 level:

![The same plot with the spillover matrix from the file](img/facs-ics/05c-pair-gating-compensated.png)

**8. Import `den_comp.csv` (optional).** The download also contains `den_comp.csv`, the matrix the FlowJo workspace uses. Its first line is a `#` comment listing the eight detector names, followed by eight rows of fractions. Press **Import** (above the grid) and choose `den_comp.csv`. FlowState reads the detector names from the comment line, so each row and column goes to the detector it names. An imported matrix is applied at once: the message beside the tabs reads "Added “den_comp” (8×8, read as fraction) and applied to 3 samples of All samples.", "den_comp" is listed under the spillover matrix from the file and marked "in use", and the box **Override spillover from the file** is ticked ("Used by 3 of 3 samples").

![The imported den_comp matrix, applied to All samples](img/facs-ics/07-import-matrix.png)

The values equal the matrix from the file to six decimal places (largest difference 5 × 10⁻⁷), so there is no reason to keep it. Press **Use spillover from the file** (or untick **Override spillover from the file**) to go back; the message reads "Spillover matrix from the file applied to 3 samples". The den_comp matrix stays in the list, unused.

## Part 3. Scales

**9. Look at the transforms.** In Compensate open the **Transforms** tab. "Workspace default" is used by every sample that has no override:

![The Transforms tab](img/facs-ics/08-transforms.png)

The six scatter parameters (FSC-A, FSC-H, FSC-W, SSC-A, SSC-H, SSC-W) are **Linear**. Every fluorescence parameter is **Logicle** with T = 262144, W = 0.5, M = 4.5 and A = 0, marked "built-in default". Logicle is linear near zero and logarithmic further out, so compensated populations with negative values stay visible. Time is linear.

**10. Change the scale of one axis.** In Gating, click the small scale label (for example "Logicle") next to an axis name. A panel offers Scale (Linear, Log, Logicle, Biexponential, Arcsinh), the T, W, M and A values and the **Axis range** (Min and Max). A scale you choose applies at once. Tick "Use as default for …" to make the choice stick for that parameter:

![The axis scale panel](img/facs-ics/16-axis-scale-menu.png)

Choosing **Linear** for the IFNg axis squashes the whole negative and dim population against zero. That is why fluorescence stays on Logicle:

![IFNg on a linear axis](img/facs-ics/09-axis-linear.png)

Gates you have drawn keep selecting the same events when you change the scale. Return the axis to Logicle before going on.

## Part 4. Gate from scratch

We follow the FlowJo hierarchy. We draw the gates on E03, the well with the clearest cytokine signal. Gates belong to the group (here "All samples"), so they apply to E01 and E05 automatically; we check that at the end of this part.

**About the counts.** A count depends on exactly where a gate lies. Drawn by eye, your gates will give numbers a little different from ours, and that is fine: the percentages should be close. To get our numbers to the event, use the vertex lists below. They are the corners of the FlowJo workspace's polygons, as stored in `8_color_ICS.wsp`. To make a polygon from a list, press Ctrl+K, choose **New gate from coordinates…**, set **Shape** to **Polygon** and paste the list into **Vertices, one per line** (one `x, y` pair per line, in the parameters' own units), then press **Create gate** and type the name. You can also draw any polygon and then type the corners into its vertex boxes in the Inspector: the list is folded under "8 vertices" (or however many the gate has); click it to open it.

Tools: in the Gating toolbar choose the rectangle (shortcut `R`), polygon (`P`), ellipse (`E`), quadrant (`Q`), range (`G`) or magnetic (`M`) tool; `V` returns to Select and edit. Rectangle: drag. Polygon: click each corner, then press Enter to close it. After you finish a gate, its name box is open: type the name and press Enter (Esc keeps the default name). Drawing and naming are one step, so one Ctrl+Z removes the named gate. To change the axes of the plot press `X` or `Y`, type the start of a parameter name and press Enter. To plot a population on its own, double-click it in the **Populations** tree on the left; it opens on the axes it was gated on.

**11. Time.** Press **Gating**, **1 plot**, select the E03 sample, and set X to `Time` and Y to `FSC-A`. With the Rectangle tool, drag from the left edge of the plot at an FSC-A of about 30,000 to the top-right corner of the plot. Name it `Time`. Then type 30720 into "FSC-A min" in the Inspector (FlowJo's value). This gate removes unstable acquisition at the start and end and anything below the FSC threshold; here it keeps all events. It shows "Time 100%" in the plot and 283,969 events in the tree.

A side you let go within a few pixels of the frame ends at the axis limit, and the Inspector says "Ends at the axis limit (left and top)". At the top of the scale such a side also includes the events stored exactly at the maximum: here several thousand events sit at the very top of the FSC-A scale (the detector was saturated), and they stay in the gate. Events beyond the end of an axis are left out of a gate drawn to that end; when there are any, the Inspector says how many and offers **Include events beyond the axis**.

![The Time gate](img/facs-ics/10-gate-time.png)

**12. Singlets.** Double-click `Time` in the tree. Set X to `FSC-W` and Y to `FSC-H` and draw a polygon round the dense body of events, leaving out the wide and the tall tails. Name it `Singlets`. The FlowJo polygon has eight corners (FSC-W, FSC-H); one of them, at FSC-H 223,232, lies above the top of the visible axis, so type it rather than click it:

```
86016, 43008
77824, 38912
72704, 66560
72704, 138240
73728, 205824
80896, 223232
91136, 104448
88064, 49152
```

With these corners: 236,780 events, 83.4 % of Time.

![The Singlets gate](img/facs-ics/11-gate-singlets.png)

**13. Live cells.** Double-click `Singlets`. Set X to `Aqua Amine` and Y to `SSC-A`. The live cells are the Aqua Amine-negative cluster at the left. Draw a polygon round it and name it `Live`. (The FlowJo workspace calls this gate `aAmine-`.) The FlowJo corners (Aqua Amine, SSC-A):

```
192.6, 16384
88.3, 9216
-55.4, 10240
-117.2, 14336
-117.2, 36864
-113.8, 81725.2
48.3, 86016
222.8, 81920
341.9, 64512
341.9, 38912
```

Result: 161,708 events, 68.3 % of Singlets. Three corners lie a little left of the visible axis, which starts at −111. The Inspector takes such a value and marks the box with a dashed outline ("beyond the axis: drawn on its edge"); the gate keeps the typed value. It refuses (red outline, with the accepted range) only a value further outside the parameter's range than half its width.

![The Live gate](img/facs-ics/12-gate-live.png)

**14. CD3+ T cells.** Double-click `Live`. Set X to `CD3` and Y to `SSC-A`. Draw a polygon round the CD3-positive cloud (it starts near 300 on the CD3 axis and runs out to about 12,000) and name it `CD3+`. The FlowJo corners (CD3 APC-H7, SSC-A):

```
307.2, 29696
471.9, 53248
1286, 79872
2481.6, 94208
11686.9, 93184
12165.6, 13312
4140.3, 5120
507.3, 5120
```

Result: 132,218 events, 81.8 % of Live.

![The CD3+ gate](img/facs-ics/13-gate-cd3.png)

**15. CD4+ and CD8+.** Double-click `CD3+`. Set X to `CD4` and Y to `CD8`. The CD4-positive cells are the bright cluster at the lower right, the CD8-positive cells the cluster at the upper left. Draw one polygon round each and name them `CD4+` and `CD8+`; the two gates must not overlap. The FlowJo corners (CD4 PE-Cy7, CD8 PerCP-Cy55), CD4+:

```
586.8, -110.6
545.5, -12
565.8, 142.3
731.6, 489.3
986.3, 849
2295, 1024.2
6672.5, 1237.9
11227.2, 526.1
12664.1, 26.5
13183.2, -117.2
3019.2, -117.2
608.6, -117.2
```

and CD8+:

```
-156.4, 37575.6
34661.7, 42413.6
40735.2, 1682.4
817.9, 849
307.2, 367.1
-156.4, 329.9
```

Results: CD4+ 81,774 events (61.8 % of CD3+), CD8+ 46,981 events (35.5 %).

![The CD4+ and CD8+ gates](img/facs-ics/14-gate-cd4-cd8.png)

**16. Cytokine gates.** Double-click `CD4+`. For each marker in turn set X to `CD3` and Y to the marker (`CD107a`, `IFNg`, `IL2`, `TNFa`) and, with the Rectangle tool, drag from the left edge of the plot, a little above the negative cluster, to the top-right corner. Name each gate after the CD4 subset and the marker, for example `CD4 IFNg+`. Then type the lower edge from the table below into the Inspector (for IFNg the box is "IFNg APC FLR-A min") and press Enter. Then double-click `CD8+` and repeat with names like `CD8 IFNg+`. The lower edges are FlowJo's:

| Marker | Lower edge in CD4+ | Lower edge in CD8+ |
| --- | --- | --- |
| CD107a PE | 3,980 | 4,140 |
| IFNg APC | 409 | 472 |
| IL2 BV421 | 1,682 | 1,192 |
| TNFa FITC | 342 | 330 |

The left, right and top sides end at the axis limits, so only the lower edge decides the count. On E03 the CD8 IFNg+ gate holds 1,225 events, 2.61 % of CD8+:

![The CD8 IFNg+ gate](img/facs-ics/15-gate-cytokine.png)

(The gate names are unique on purpose. FlowState refuses to give a gate the name of another population in the same place ("Another population here is already called …") and keeps the old name.)

**17. The population tree.** With E03 selected, the Populations list now reads as below. Long names are shortened in the middle to fit the panel; point at a row to see the whole name, or drag the panel wider.

![The gating tree for E03](img/facs-ics/17-tree-E03.png)

| Population | Count | % of parent |
| --- | --- | --- |
| Time | 283,969 | 100 % |
| Singlets | 236,780 | 83.4 % |
| Live | 161,708 | 68.3 % |
| CD3+ | 132,218 | 81.8 % |
| CD4+ | 81,774 | 61.8 % |
| CD4 CD107a+ | 59 | 0.072 % |
| CD4 IFNg+ | 595 | 0.73 % |
| CD4 IL2+ | 63 | 0.077 % |
| CD4 TNFa+ | 286 | 0.35 % |
| CD8+ | 46,981 | 35.5 % |
| CD8 CD107a+ | 814 | 1.73 % |
| CD8 IFNg+ | 1,225 | 2.61 % |
| CD8 IL2+ | 127 | 0.27 % |
| CD8 TNFa+ | 822 | 1.75 % |

These are the counts with the corners and edges above. Gates drawn by eye give slightly different counts; the percentages should still be close (CD4+ about 62 %, CD8+ about 35 %). The tree lists gates in the order you made them (here CD4+ and its gates before CD8+); drag a row onto the upper or lower third of another, or use Alt+Up and Alt+Down, to reorder them.

**18. Apply the gates to all three samples.** Nothing to do: click the E01 and E05 samples in the Samples list. The gates are drawn on the group, so the tree fills with their counts at once:

![The same gates on E01](img/facs-ics/18-tree-E01.png)

| Population | E01 | E03 | E05 |
| --- | --- | --- | --- |
| Singlets | 239,007 (82.4 %) | 236,780 (83.4 %) | 235,718 (82.6 %) |
| Live | 164,557 (68.9 %) | 161,708 (68.3 %) | 161,137 (68.4 %) |
| CD3+ | 133,742 (81.3 %) | 132,218 (81.8 %) | 131,571 (81.7 %) |
| CD4+ | 82,469 (61.7 %) | 81,774 (61.8 %) | 81,188 (61.7 %) |
| CD8+ | 47,193 (35.3 %) | 46,981 (35.5 %) | 46,644 (35.5 %) |

(The percentage is of the parent population.) The phenotype of the T cells is the same in the three wells to within a few tenths of a percent, so differences in the cytokine gates are not an artefact of the upstream gating. If one sample needed a different gate position, you would select the gate and tick "Edit for this sample only" in the Inspector; the sample is then marked "tailored" in the sample lists.

## Part 5. Check against the FlowJo workspace

FlowState can read the FlowJo workspace and compare its counts with the counts FlowJo stored in it. This is a good way to check your own gating and FlowState itself.

**19. Save, then start a fresh project.** Press Ctrl+S to save your gated project (see Part 9). Then use Ctrl+K and "New project" and import the three FCS files again, so that the workspace gates are not mixed with yours.

**20. Open the workspace.** Press **FlowJo / Gating-ML…** and choose `8_color_ICS.wsp`. An import review opens. It names the workspace, "FlowJo 10.6.2 · 3 samples · 2 groups · up to 14 gates", and matches each workspace sample to an imported file "by file name":

![The FlowJo import review](img/facs-ics/20-wsp-review.png)

The box "3 warnings from the importer" says that each sample is in two FlowJo groups (All Samples and DEN) and that FlowState puts each sample in the group that owns its gates. Press **Import into 3 samples**.

**21. Read the verification.** A summary compares every gated population with FlowJo's count. The badges read "11 exact", "1 differ slightly", "33 differ" and "0 without a FlowJo count". The box "3 warnings from the importer" says that table definitions and layout pages are not imported yet and that "gates on Time were converted from seconds to raw ticks using $TIMESTEP"; **Notes** holds remarks that are not losses (here, that each sample is in two FlowJo groups). The table below lists every population with the columns SAMPLE, POPULATION, FLOWJO, FLOWSTATE, DIFF, % DIFF and RESULT. RESULT reads "exact", "differs by N events" for a difference of a few events (the "differ slightly" badge) or "differs". The rows are in sample and hierarchy order; the menu above the badges switches to "Differences first". Scroll the table for the rest of the rows, or press **Hide details** to fold it. Press **Export verification CSV** to save the whole comparison (`flowjo-verification.csv`); its Status column uses the words exact, differs slightly and differs (in our run 11, 1 and 33).

![The import summary and verification table](img/facs-ics/21-wsp-summary.png)

Press **Open Gating** to see the imported gates (the samples are now in the group "DEN"). The workspace's matrix was imported too: in Compensate the group DEN uses "Acquisition-defined", which overrides the spillover matrix from the file with the same values.

![The gates imported from the workspace](img/facs-ics/22-wsp-gating.png)

**22. Compare.** For sample E03 the counts are:

| Population (FlowJo name) | FlowJo | FlowState, imported gates | Our gates (Part 4) |
| --- | --- | --- | --- |
| Time | 283,968 | 283,968 | 283,969 |
| Singlets | 237,375 | 236,780 | 236,780 |
| aAmine- (our Live) | 162,117 | 161,823 | 161,708 |
| CD3+ | 132,388 | 132,200 | 132,218 |
| CD4+ | 81,990 | 81,855 | 81,774 |
| CD4+ CD107a+ | 62 | 59 | 59 |
| CD4+ IFNg+ | 607 | 598 | 595 |
| CD4+ IL2+ | 74 | 64 | 63 |
| CD4+ TNFa+ | 298 | 288 | 286 |
| CD8+ | 47,046 | 46,965 | 46,981 |
| CD8+ CD107a+ | 817 | 814 | 814 |
| CD8+ IFNg+ | 1,229 | 1,224 | 1,225 |
| CD8+ IL2+ | 129 | 127 | 127 |
| CD8+ TNFa+ | 827 | 821 | 822 |

What the comparison tells you:

- The total events and the Time gate agree (the Time gate in E01 differs by 6 events and in E05 by 87).
- FlowState finds about 0.25 to 0.30 % fewer events than FlowJo in the Singlets gate (E01 −690, E03 −595, E05 −704 events). Downstream populations then differ by 0.14 to 0.20 %, and the small cytokine gates by a handful of events (for example IL2+ in CD4+ of E03: 74 against 64, which is a large percentage of a tiny count).
- **Which count is right?** The gate in the workspace is a polygon with stored corners, and whether an event lies inside it is a matter of arithmetic. FlowKit, the open-source Python library that reads FlowJo workspaces and from which these files come, evaluates the same workspace on the same files and gets FlowState's numbers exactly for every population above (Singlets 236,780; aAmine- 161,823; CD3+ 132,200; CD4+ 81,855; CD8+ 46,965; CD4+ IL2+ 64; E05 Time 284,846). Testing the Singlets polygon directly against the raw FSC-W and FSC-H values also gives 236,780. The counts FlowJo stored are therefore not what the stored gates select in these files. The likely reason is that the workspace was saved from FlowJo's analysis of the original acquisitions, before the files were cleaned (the file names end in `_clean`), but neither file says so.
- So: FlowState applies the workspace's gates exactly. Expect a FlowJo workspace to agree to the event when it was analysed on the same files (the FlowState test suite checks this on public workspaces), and treat a small, consistent offset like this one as a sign that the files or the gates changed after FlowJo counted them.
- **Why do our gates differ from the imported ones, with the same corners?** Singlets, on two linear axes, agrees to the event. From Live on, the gates lie on logicle axes, and a polygon's sides are straight on the scale it was drawn on. The imported gates keep the workspace's logicle settings (W = 1, M = 4.42), while the gates of Part 4 were drawn on FlowState's default (W = 0.5, M = 4.5), so the same corners enclose a slightly different area. The rectangles of step 16 also end at the axis limits, where FlowJo's stop just short of them.
- Over the 45 comparisons (15 populations in each of three samples, including all events) FlowState reports 11 exact, 1 differing slightly and 33 differing, as in the badges above.

## Part 6. Tables

Reopen the project you saved with your own gates (Ctrl+O, or drop the file on the page).

**23. Create the table.** Press **Tables**, then **Create counts and % parent table**. You get a table named "Counts and % parent" with one row per sample and, for every gate, a "Count" and a "% of parent" column (29 columns):

![The counts table](img/facs-ics/30-table.png)

Scroll the table sideways to reach the cytokine columns. The % of parent of each cytokine gate is there already:

![The cytokine columns](img/facs-ics/31-table-cytokines.png)

**24. Add a median.** Type `cd8 ifng+ median ifng apc` into "Find a column…" and pick "CD8 IFNg+ · Median (IFNg APC FLR-A)". The list closes and a column of that name is added at the right (30 columns). It gives the brightness of the IFNg-positive CD8 cells: 1,055 in E01 (only 2 cells), 3,615 in E03 and 7,414 in E05. For several columns at once use **Add several…**, which lets you tick populations, statistics and parameters and adds every combination.

**25. Export.** Press **CSV** to download the table (it is named "Counts and pct parent.csv"). The values are:

| Sample | CD4+ IFNg+ | CD4+ TNFa+ | CD8+ CD107a+ | CD8+ IFNg+ | CD8+ IL2+ | CD8+ TNFa+ |
| --- | --- | --- | --- | --- | --- | --- |
| E01 | 4 (0.0049 %) | 21 (0.025 %) | 73 (0.15 %) | 2 (0.0042 %) | 10 (0.021 %) | 8 (0.017 %) |
| E03 | 595 (0.73 %) | 286 (0.35 %) | 814 (1.73 %) | 1,225 (2.61 %) | 127 (0.27 %) | 822 (1.75 %) |
| E05 | 9 (0.011 %) | 28 (0.034 %) | 309 (0.66 %) | 349 (0.75 %) | 65 (0.14 %) | 337 (0.72 %) |

(count, and % of parent in brackets.) The CSV keeps full precision; the **Decimals** menu rounds it. "More formats…" offers TSV, CSV for LIMS, CSV for Excel, a long CSV with one row per sample and statistic, the footnotes as a text file, and Prism grouped tables.

## Part 7. A chart

**26. Chart the wells.** In the Tables view open the **Charts** tab and press **New chart**. Under **Data**:

- Open **Columns** and untick "Time · % of parent", then tick the four columns "CD8 IFNg+ · % of parent", "CD8 TNFa+ · % of parent", "CD8 CD107a+ · % of parent" and "CD8 IL2+ · % of parent".
- Set **Group by** to "Tag Well" (the tag from step 3), so that each well is its own group, and the chart type to "Bar (mean ± error)".
- Open **Figure**, set the panel option to "Grouped on one axis", tick **Legend**, type "% of CD8+ T cells" as the **Y label** (under the chart) and type "CD8 cytokines by well" in the chart name box (beside **New chart**). The figure size stays at "Default 90 × 60 mm".
- Leave **Tests** off.

![The chart in the Tables view](img/facs-ics/32-chart.png)

There is one sample per well, so each bar is a single value and has no error bar. **A statistical test would mean nothing with n = 1 per group, so we do not run one.** To compare conditions statistically you need replicate wells or donors per condition. PNG, SVG and PDF in the chart toolbar save the figure at the size set under Figure; this is the PNG export (300 dpi, 1063 × 709 pixels, `CD8_cytokines_by_well.png`):

![The exported chart](img/facs-ics/33-chart-export.png)

## Part 8. A gating-strategy page

**27. Create the page.** Press **Layout**, then **Gating strategy page** in the left list. The dialog "Gating strategy" asks for a sample (we used E03), where to start (All events), which gates to include, plots per row, plot type and whether to make "One page per sample (3) of All samples". Press **Add page (13 plots)**. (Gates that share axes share a plot, so 14 gates give 13 plots.) The page shows each gate on its parent, in hierarchy order, with the percentage of parent on every gate:

![The gating strategy page](img/facs-ics/40-layout-strategy.png)

**28. Export.** Press **Export**. The menu offers "All pages as PDF (this sample)", "This page as SVG", "This page as PNG", "Copy page as PNG", "All pages, all samples as one PDF", "All pages, all samples as PNG zip" and "One PDF per sample, with header (zip)", with a **Resolution** (150, 300 or 600 dpi; we used 300) and what a PNG covers (Content only or Whole page). File names join their words with underscores, for example `All_samples_strategy_101_DEN084Y5_15_E03_009_clean.pdf`. The PDF of this page was 683 KB and the PNG 1.5 MB.

## Part 9. Save the project

**29. Save.** (If you saved at step 19, save again now to include the table, chart and layout.) Press **Save project…** at the bottom left (or Ctrl+S). FlowState writes a `.flowstate` file that holds the FCS data, compensation, gates, tables, chart and layout. The first save of a project without a name suggests one: here, with only the "All samples" group, the name of the first sample. In a browser that cannot write to a chosen file it downloads a copy to your Downloads folder and says "Saved a copy to Downloads (101_DEN084Y5_15_E01_008_clean.flowstate)". The file here is about 41 MB, because the FCS files are inside it. The project is also autosaved in the browser; the status bar shows "Autosaved just now".

**30. Reopen it.** Press Ctrl+O (or drop the file on the page). Ctrl+O always opens a file chooser; if you have unsaved changes, FlowState first asks whether to save them. The title becomes the file name and the table, chart, 14 gates and layout page are back. The Workspace columns you added (the START TIME keyword column and the Well tag column) are saved with the project and come back too.

## What you found

- **The panel works and the compensation is sound.** The spillover matrix stored in the files is identical to `den_comp.csv`, and IFNg and CD3 are cleanly separated once it is applied.
- **The T cell phenotype is the same in all three wells.** About 82–83 % of events are singlets, 68–69 % of those are live and 81–82 % of live cells are CD3+; CD4+ cells are 62 % and CD8+ cells about 35 % of CD3+ cells in every well.
- **The cytokine response differs between wells, and it is mostly in CD8 T cells.** In E03, 2.61 % of CD8 T cells make IFNg, 1.75 % TNFa and 1.73 % express CD107a (CD4: 0.73 % IFNg, 0.35 % TNFa). E05 is weaker (CD8 IFNg 0.75 %, TNFa 0.72 %, CD107a 0.66 %) and E01 is at background (CD8 IFNg 0.0042 %, i.e. 2 cells).
- **CD107a in CD4 T cells does not change** (0.07–0.09 % in all three wells), so it is background for that subset here.
- Each well is a single sample, so these are descriptions of three wells, not a tested difference.
- **The imported FlowJo gates select exactly what an independent implementation (FlowKit) selects.** FlowJo's stored counts are 0.14–0.3 % higher for the large gates, a consistent offset that comes from the workspace, not from the gating.

## Next steps

- **Reuse the gating.** In Gating, press **Save as gating preset…** (bottom of the Populations list) to store the gates as a preset: name the marker for each channel so the preset can be matched to another experiment's channels, then use **Apply gating preset…** on new data.
- **More samples.** Add replicate wells or donors, group them by a keyword or tag, and use the Charts statistics (switched off here) once you have n ≥ 3 per group. See [Charts](charts.md).
- **Overlay conditions.** On a Layout page use **Overlay** to put the same plot of two samples in one panel.
- **Other views.** The QC and Analysis views in the left bar work on the same samples and gates. See the [user guide](../user-guide.md).
