# Tutorial: which cells respond to B-cell receptor cross-linking? (mass cytometry)

In this tutorial you analyse a published mass cytometry (CyTOF) experiment from start to finish in FlowState: import 16 files, set up groups and transforms, clean the data with one gate, find cell types by clustering, and test which cell types change their signalling after stimulation. Every number and screenshot below comes from a real run of the app.

## The data set

- **Source.** Bodenmiller B. et al., "Multiplexed mass cytometry profiling of cellular states perturbed by small-molecule regulators", *Nature Biotechnology* 30, 858-867 (2012), doi:10.1038/nbt.2317. The data are distributed in the Bioconductor package HDCytoData (Weber & Soneson, *F1000Research* 2019) and are used in the CyTOF workflow of Nowicka et al., *F1000Research* 2017, doi:10.12688/f1000research.11622.3.
- **Samples.** Peripheral blood mononuclear cells (PBMCs) from 8 healthy donors. Each donor was measured twice: after 30 minutes with a B-cell receptor cross-linker (**BCR-XL**) and left unstimulated (**Reference**). That makes 16 FCS files and 172,791 cells. The files are named `PBMC8_30min_patient<N>_<BCR-XL|Reference>.fcs` and carry two keywords, `Condition` (BCR-XL or Reference) and `Patient` (P1 to P8).
- **What was measured.** 35 parameters: `Time`, `Cell_length`, 10 lineage markers (CD3, CD45, CD4, CD20, CD33, CD123, CD14, IgM, HLA-DR, CD7), 14 signalling markers (pNFkB, pp38, pStat5, pAkt, pStat1, pSHP2, pZap70, pStat3, pSlp76, pBtk, pPlcg2, pErk, pLat, pS6), 7 barcode channels (BC1 to BC7) and two DNA intercalator channels (DNA-1, DNA-2). The values are raw ion counts. The cells were already gated for single, live, CD45-positive cells.
- **The question.** Which cell types respond to BCR cross-linking, and in which signalling markers?

## What you need

- A browser with FlowState (or the desktop app). Nothing is uploaded; the data stay on your computer.
- The 16 FCS files. Get them with `scripts/fetch-demo-data.sh` (they land in `demo/datasets/cytof_bcrxl/`; the CyTOF export step needs R with flowCore) or download the release asset `flowstate-demo-data.zip`, which contains the same files.
- About 15 minutes. The two analyses take 7 seconds (FlowSOM) and about 80 seconds (UMAP) on a 16-core computer.

---

## Part 1. Set up the workspace

### Import the files and make two groups

1. Open the **Workspace** view. Press **Import FCS files…** (or drop all 16 files on the page) and select the 16 files. They import in a few seconds and the status column of each row shows **ready**. The footer reads "16 samples · 172,791 events". The **Cytometer** column says **CyTOF** for every file, because the files carry `$CYT = CyTOF`.
2. Show the donor in the table: press **Keyword column** (above the table), type `Patient` in the search box and click **Patient**. Close the picker with Esc. A **Patient** column (P1 to P8) appears. (The same picker also offers `Condition`.)
3. Make one group per condition. Above the group list, click the first small icon, **Create group from a keyword rule**. In the dialog "New group from a rule", set **Samples whose** to **Condition**, then tick **One group per value** (it lists the values "BCR-XL, Reference"). The dialog previews the result: "16 samples match in 2 groups · 16 samples will move". Click **Create 2 groups and move 16 samples**.

![The rule dialog with One group per value ticked](img/cytof-bcrxl/01-group-rule.png)

You now have two groups with 8 samples each, **BCR-XL** and **Reference**. Click **All groups** to see all 16 samples with their group and donor. Files you import later that match the rule join the right group automatically.

![The workspace: two groups and a Patient column](img/cytof-bcrxl/02-groups-keywords.png)

> Why groups matter. Gates, tables and charts in FlowState follow groups. Here the groups are also the two sides of every comparison later on, and the `Patient` keyword is what pairs a BCR-XL sample with its Reference sample.

### Choose the transform: arcsinh with cofactor 5

Mass cytometry values are counts with many zeros and a wide range. The standard display for them is the inverse hyperbolic sine, `arcsinh(x / 5)` ("cofactor 5"), which is linear near zero and logarithmic above about 5 counts.

4. Open **Compensate** and click the **Transforms** tab. There is no compensation to do for mass cytometry; the page says "No compensation is applied to this group".
5. Look at the **In PBMC8_30min_patient1_BCR-XL** column. FlowState recognises these channels as mass cytometry channels and its built-in default for every marker, barcode and DNA channel is **Arcsinh** with **Cofactor 5** ("Arcsinh built-in default"). `Time` and `Cell_length` are Linear. So there is nothing to set: the default is already the standard CyTOF display.

![Default transforms](img/cytof-bcrxl/03-transforms-default.png)

6. If you want a different cofactor, change it here: pick a parameter's **Cofactor** box under **Workspace default**, or use the **Preset…** menu (it offers **CyTOF asinh 5** as well as Logicle, biexponential and log presets for all colour parameters at once). Changes made here apply to every sample without its own override.

Gates keep selecting the same events when you change a transform later (each gate remembers the scale it was drawn on).

### Look at the data

7. Open **Gating** and click `PBMC8_30min_patient2_BCR-XL` in the sample list. Click **1 plot** in the toolbar to get one large plot. Press `X`, type `CD3` and press Enter; press `Y`, type `CD20` and press Enter. The plot shows 16,675 events. T cells sit at CD3 high, CD20 near 0 (the dense band) and a few B cells sit at CD20 high, CD3 near 0.

![CD3 against CD20, arcsinh scale](img/cytof-bcrxl/05-biaxial-cd3-cd20.png)

8. Now plot CD4 against CD7: press `X`, type `CD4` and press Enter; press `Y`, type `CD7`, Enter. Two populations appear: CD4-negative cells at 0 and CD4-positive cells at tens to a few hundred counts.

![CD4 against CD7](img/cytof-bcrxl/06-biaxial-cd4-cd7.png)

### A sanity gate: DNA-positive cells

The cells were pre-gated, so almost all events should be intact, DNA-containing cells. A gate on the two iridium DNA channels confirms that and removes the few leftovers.

9. Set the axes to `DNA-1` (X) and `DNA-2` (Y). Events form one diagonal cloud.
10. Choose the rectangle tool (second icon in the toolbar, shortcut `R`) and drag a rectangle that covers the cloud and leaves out the sparse tail at low DNA, from about 11 on DNA-1 and 15 on DNA-2 up to the top right corner. Press Enter to accept the proposed name. Select the gate in the **Populations** tree (or on the plot) and rename it in the inspector: change **Name** to `DNA+ cells` and press Enter.

In `PBMC8_30min_patient2_BCR-XL` the gate holds **16,577 of 16,675 events (99.4 % of parent)**. Over all 16 samples it keeps 171,660 of 172,791 events (99.35 %); no sample is below 98.8 %. The cells really were clean.

![The DNA+ cells gate](img/cytof-bcrxl/07-dna-gate.png)

11. Gates belong to a group, and you drew this one on a BCR-XL sample, so the Reference group does not have it yet. Click the gate in the tree and press Ctrl+C, click `PBMC8_30min_patient2_Reference` in the sample list and press Ctrl+V. A message says "Pasted DNA+ cells into All events". From now on every sample of both groups has a **DNA+ cells** population.

---

## Part 2. Find cell types by clustering

### FlowSOM on the 10 lineage markers

12. Open **Analysis** and click the **FlowSOM** card. The form has three columns: samples and populations, parameters, settings.
13. **Samples and populations.** Set **Population for all samples** to `/DNA+ cells`. Both groups, **BCR-XL** and **Reference**, are ticked already (8/8 each), so all 16 samples are used.
14. **Parameters.** Press **None**, then tick the 10 lineage markers: CD3, CD45, CD4, CD20, CD33, CD123, CD14, IgM, HLA-DR and CD7. Do not tick signalling markers; the clusters should describe cell types, not signalling state. Each ticked marker's transform menu already reads **Workspace (asinh(x/5))**, the arcsinh cofactor 5 from Part 1; leave it. After the run the inspector lists each marker as "asinh(x/5)".

15. **Settings.** Leave **Events per sample** at 200000 (all events are used; the hint says "More than the 172,791 events the samples hold: all events are used"). Set **Seed** to `42`, **Grid width** to `10`, **Grid height** to `10` and **Metaclusters** to `10`. Leave **Passes** at 10 and **Consensus metaclustering** off.

![The FlowSOM form](img/cytof-bcrxl/08-flowsom-form.png)

The bar at the bottom of the form reads "10 parameters · 172,791 events · est. 3 s to 7 s".

16. Press **Run**. It finishes in **7.4 s** and uses **171,660 events** (the events inside DNA+ cells) from 16 samples. Results appear below the run list. The inspector records the run: seed 42, events used 171,660, time 7.4 s.

![FlowSOM results](img/cytof-bcrxl/09-flowsom-results.png)

Settings and timings of this run (16-core compute node):

| Setting | Value |
| --- | --- |
| Population | /DNA+ cells, all 16 samples |
| Parameters | CD3, CD45, CD4, CD20, CD33, CD123, CD14, IgM, HLA-DR, CD7 (arcsinh, cofactor 5) |
| Events | 171,660 (all) |
| Grid, passes, metaclusters | 10 x 10, 10, 10 |
| Seed | 42 (the same seed and inputs always give the same clusters) |
| Time | 7.4 s |

### Read the clusters with the heatmap

17. Scroll to **Cluster phenotypes** (the heatmap). Click **Min-max** and tick **Values**. Each row is a metacluster (its share of events is next to the id); each column is a marker; the number is the median of that marker in the cluster, scaled from 0 (lowest cluster) to 1 (highest cluster). "Order by similarity" keeps similar rows together.

![Heatmap of the 10 metaclusters](img/cytof-bcrxl/10-heatmap-10.png)

The values (min-max scaled medians) are:

| Cluster | Share | CD3 | CD4 | CD7 | CD20 | IgM | CD33 | CD14 | HLA-DR | CD123 | CD45 | Reads as |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 3.4 % | .52 | .47 | .04 | .06 | .01 | **1.00** | **1.00** | **1.00** | .25 | 1.00 | Monocytes (CD33+ CD14+ HLA-DR+) |
| 6 | 3.8 % | .37 | .66 | .00 | .21 | .00 | .26 | .17 | .38 | .04 | .97 | Myeloid, CD14 and CD33 lower; CD4 expressed |
| 2 | 5.8 % | .31 | .07 | .05 | .00 | .01 | .12 | .17 | **.89** | .08 | .94 | HLA-DR high, CD14 low: dendritic-cell-like |
| 4 | 5.2 % | .08 | .01 | .01 | **1.00** | **1.00** | .21 | .03 | **.94** | .02 | .90 | B cells (CD20+ IgM+ HLA-DR+) |
| 3 | 1.1 % | .23 | .05 | .04 | .01 | .01 | .03 | .25 | .27 | **1.00** | .45 | CD123+ cells: plasmacytoid DC-like (basophils also carry CD123, so this label is approximate) |
| 8 | 35.4 % | **1.00** | **1.00** | .73 | .01 | .00 | .00 | .00 | .00 | .00 | .96 | CD4 T cells (CD3+ CD4+) |
| 10 | 11.0 % | .93 | .00 | **.94** | .00 | .01 | .00 | .01 | .10 | .00 | .98 | CD3+ CD4- CD7+ T cells (CD8 T) |
| 5 | 14.4 % | .69 | .01 | .08 | .00 | .00 | .01 | .01 | .01 | .01 | .97 | CD3+ CD4- CD7-low T cells |
| 9 | 17.6 % | .15 | .00 | **1.00** | .00 | .00 | .00 | .05 | .06 | .01 | .87 | CD3- CD7+ cells: NK cells |
| 7 | 2.2 % | .00 | .01 | .02 | .01 | .00 | .00 | .01 | .00 | .00 | .00 | CD45 and every lineage marker negative: debris or CD45-low cells |

Cluster sizes are 5,862 / 10,033 / 1,879 / 8,931 / 24,785 / 6,459 / 3,705 / 60,847 / 30,266 / 18,893 events for clusters 1 to 10.

### Merge clusters that are the same cell type

Clusters 1 and 6 are both CD33+ myeloid cells with HLA-DR, and clusters 5 and 10 are both CD3+ CD4- T cells that differ in how much CD7 they carry. They are better treated as one cell type each.

18. Scroll to **Merge metaclusters**. Tick **1** and **6** and press **Merge metaclusters**. Then tick **5** and **10** and press **Merge metaclusters** again. The note reads "Merged so far: 1+6, 5+10." The merged cluster keeps the lowest id, so you now have clusters 1, 2, 3, 4, 5, 7, 8 and 9. (One undo restores a split.)

![The heatmap after merging](img/cytof-bcrxl/11-heatmap-merged.png)

The merged clusters hold 12,321 events (7.2 %, id 1) and 43,678 events (25.4 %, id 5). The others keep their sizes: 2 = 10,033 (5.8 %), 3 = 1,879 (1.1 %), 4 = 8,931 (5.2 %), 7 = 3,705 (2.2 %), 8 = 60,847 (35.4 %), 9 = 30,266 (17.6 %).

### Turn the clusters into gates

19. In **Gates from clusters** leave **Inside** at `/DNA+ cells` and press **Make gates from clusters**. FlowState reports "16 cluster gates created in groups BCR-XL, Reference inside /DNA+ cells" (8 clusters in each of the 2 groups). They show up as populations in **Gating** and as rows you can use in **Tables**.
20. Open **Gating**. Under **DNA+ cells** you find one gate per cluster with an automatic name built from the markers that are high ("MC1 CD33+ CD14+ HLA-DR+ CD7-", "MC4 IgM+ CD20+ HLA-DR+ CD7- CD3-", "MC8 CD4+", "Metacluster 5" for the merged cluster, and so on). Rename each gate to its cell type: click it in the tree and change **Name** in the inspector. Do it once in a BCR-XL sample and once in a Reference sample, because each group has its own gates:

| Cluster | Name |
| --- | --- |
| 1 | Monocytes |
| 2 | DCs (HLA-DR+) |
| 3 | pDCs (CD123+) |
| 4 | B cells |
| 5 | CD8 T cells |
| 7 | CD45-low |
| 8 | CD4 T cells |
| 9 | NK cells |

("CD8 T cells" is shorthand here: CD8 itself was not measured, so this population is the CD3+ CD4- T cells, which are mostly CD8 T cells.)

In `PBMC8_30min_patient2_BCR-XL` (16,577 DNA+ events) the tree then reads: Monocytes 565 (3.41 %), DCs 526 (3.17 %), pDCs 136 (0.82 %), B cells 386 (2.33 %), CD8 T cells 5,809 (35.0 %), CD45-low 311 (1.88 %), CD4 T cells 5,923 (35.7 %), NK cells 2,921 (17.6 %). Percentages in the tree are of the parent, DNA+ cells.

![The renamed cell-type gates](img/cytof-bcrxl/12-gating-tree-named.png)

### UMAP on the same markers

21. Back in **Analysis**, click the **UMAP** card. Set the form up like the FlowSOM one: **Population for all samples** `/DNA+ cells` (both groups are ticked already), press **None**, tick the same 10 lineage markers. (The form also offers a **Same samples as FlowSOM 1** link.) Under **Settings** set **Events in total** to `48000`, which the form describes as "Split across the 16 samples: up to 3,030 each", and **Seed** to `42`. Leave **Neighbours** at 15, **Min distance** at 0.1 and **Epochs** empty (automatic).

![The UMAP form](img/cytof-bcrxl/13-umap-form.png)

22. Press **Run**. The form estimated "40 s to 85 s"; the run took **1 min 17 s** and embedded **47,950 events** of the 171,660 (the smaller samples contribute all their events). The plot shows 40,000 of them at a time.

![UMAP of the 16 samples](img/cytof-bcrxl/14-umap-plain.png)

| Setting | Value |
| --- | --- |
| Population | /DNA+ cells, all 16 samples |
| Parameters | the same 10 lineage markers, arcsinh cofactor 5 |
| Events | 48,000 requested, 47,950 used (up to 3,030 per sample) |
| Neighbours, min distance, epochs | 15, 0.1, automatic |
| Seed | 42 |
| Time | 1 min 17 s |

23. **Colour by cluster.** Set **Colour** to **FlowSOM 1 (clusters)**. The islands of the map are the cell types: the top-right island (cluster 4) is the B cells, the large grey region on the left (cluster 8) the CD4 T cells, the green region at the bottom (cluster 9) the NK cells.

![UMAP coloured by FlowSOM cluster](img/cytof-bcrxl/15-umap-clusters.png)

24. **Colour by a lineage marker.** Set **Colour** to **CD20(Sm147)Dd · CD20**. Only the top-right island lights up, which confirms it as the B cells. Try CD3 as well.

![UMAP coloured by CD20](img/cytof-bcrxl/16-umap-cd20.png)

![UMAP coloured by CD3](img/cytof-bcrxl/17-umap-cd3.png)

25. **Colour by pS6, split by condition.** The embedding was computed on lineage markers only, so you can colour it by a signalling marker without circularity. Set **Colour** to **pS6(Yb172)Dd · pS6**. With **Sample** on **All samples** the colours of both conditions are mixed. To compare conditions, pick one donor's two samples in turn: **Sample** = `PBMC8_30min_patient3_BCR-XL`, then `PBMC8_30min_patient3_Reference`.

![pS6 in donor P3, BCR-XL](img/cytof-bcrxl/19-umap-ps6-bcrxl.png)

![pS6 in donor P3, Reference](img/cytof-bcrxl/20-umap-ps6-reference.png)

The B-cell island (top right) is bright yellow-green after BCR-XL and darker teal in the Reference sample, and the region on the right-hand side of the map (the myeloid clusters) is teal after BCR-XL and mostly dark purple in the Reference sample. Note that each view sets its own colour range; read the legend under the plot. (The Analysis view has no side-by-side split by group, so the tables and charts below give the numbers.)

---

## Part 3. Measure signalling per cell type

### Cell-type frequencies

26. Open **Tables**. Press **Create counts and % parent table**. You get a table with one row per sample and a Count and a % of parent column for every population. Rename it in the inspector (**Table**, name box) to `Cell-type frequencies`.

![Frequency table](img/cytof-bcrxl/23-table-frequencies.png)

The mean percentage of DNA+ cells in each population (BCR-XL / Reference):

| Population | BCR-XL | Reference |
| --- | --- | --- |
| Monocytes | 3.7 % | 11.3 % |
| DCs (HLA-DR+) | 7.3 % | 5.0 % |
| pDCs (CD123+) | 1.2 % | 0.9 % |
| B cells | 4.6 % | 6.3 % |
| CD8 T cells | 27.2 % | 22.4 % |
| CD45-low | 2.0 % | 2.3 % |
| CD4 T cells | 33.3 % | 37.8 % |
| NK cells | 20.8 % | 14.1 % |

DNA+ cells make up 99.35 % (BCR-XL) and 99.32 % (Reference) of all events.

> Read frequencies with care. The clusters were defined on lineage markers, and the stimulation can shift the level of some of those markers. The "Monocytes" cluster, for example, holds 3.7 % of the BCR-XL cells but 11.3 % of the Reference cells; part of that difference is likely cells moving between neighbouring clusters, not cells disappearing. Use frequencies to describe the clusters, and use the signalling medians below, which are per cell type, for the biology.

### Median signalling per cell type and sample

27. Press **+** next to **Tables** (New blank table) and rename the new table `Signalling medians`.
28. Press **Add several…**. In the dialog, tick the population **B cells**, the statistic **Median** and the parameters **pS6**, **pp38**, **pBtk**, **pPlcg2** and **pErk**. The dialog says "5 new columns". Leave **Space** on **data** (ion counts) and press **Add 5 columns**.

![The Add columns dialog](img/cytof-bcrxl/21-add-columns.png)

29. Press **Add several…** again: tick **Monocytes**, **CD4 T cells**, **CD8 T cells** and **NK cells**, the statistic **Median** and the parameter **pS6** ("4 new columns"). Press **Add 4 columns**.
30. Press **Add several…** once more and add **B cells** with **Median** for the other nine signalling markers (pNFkB, pStat5, pAkt, pStat1, pSHP2, pZap70, pStat3, pSlp76, pLat; "9 new columns"). The table now has 18 columns.
31. Give the columns short names. In the inspector, under **COLUMNS**, type a name into each **Label of column** box, for example `B cells pS6`, `Monocytes pS6`, and press Enter. The charts reuse these names.

![Median signalling per sample](img/cytof-bcrxl/22-table-signalling.png)

The table has 16 rows, one per sample. The medians are in data units, ion counts. For example, median pS6 in B cells:

| Donor | BCR-XL | Reference |
| --- | --- | --- |
| P1 | 183.3 | 6.448 |
| P2 | 106 | 7.314 |
| P3 | 127.4 | 8.964 |
| P4 | 149.1 | 12.32 |
| P5 | 138.5 | 8.966 |
| P6 | 87.23 | 4.787 |
| P7 | 107.2 | 9.721 |
| P8 | 86.55 | 10.73 |

Mean over donors: 123.1 (BCR-XL) against 8.66 (Reference), about 14-fold. The median of an ion-count distribution does not change under arcsinh, but the mean and the paired tests do; the **Space** setting "scale (as displayed)" gives the same columns on the arcsinh scale if you prefer to test there.

### Paired charts

Each donor has one BCR-XL and one Reference sample, so the right comparison is paired by donor.

32. In **Tables**, open **Signalling medians** and click the **Charts** tab, then **New chart**. In **Data**: open **Columns (…)**, untick everything and tick `B cells pS6`. Set **Chart type** to **Paired (before / after)**. The groups are **BCR-XL** and **Reference** (the group menu is on **Group**), and **Pair samples by** is set to **Paired by: Patient**. Tick **Tests** under **Statistics**. Name the chart `B cells pS6` in the **Chart name** box.

![Median pS6 in B cells, paired by donor](img/cytof-bcrxl/24-chart-bcell-ps6.png)

The statistics table under the chart lists both paired tests:

| Test | Statistic | df | p | Difference (BCR-XL minus Reference) |
| --- | --- | --- | --- | --- |
| Paired t-test (two-sided) | t = 9.77 | 7 | **2.5e-5** | 114.5 (95 % CI 86.79 to 142.2), Hedges g = 3.07 |
| Wilcoxon signed-rank (exact), two-sided | 0 | | **0.00781** | 111.5 (95 % CI 86.63 to 147.6) |

All 8 donors go the same way, so the exact Wilcoxon test gives its smallest possible p for 8 pairs, 0.00781. The bracket shows `****`.

33. Make two more charts the same way (**New chart**, columns, **Paired (before / after)**, **Tests**): `Monocytes pS6` and `CD4 T cells pS6`.

![Median pS6 in monocytes](img/cytof-bcrxl/25-chart-mono-ps6.png)

![Median pS6 in CD4 T cells](img/cytof-bcrxl/26-chart-cd4-ps6.png)

| Cell type | pS6 BCR-XL (mean) | pS6 Reference (mean) | Paired t-test p | Wilcoxon p | Difference |
| --- | --- | --- | --- | --- | --- |
| B cells | 123.1 | 8.66 | 2.5e-5 | 0.00781 | 114.5 |
| Monocytes | 10.83 | 0.111 | 2.7e-4 | 0.00781 | 10.72 (6.945 to 14.49) |
| CD4 T cells | 0.505 | -0.200 | 0.00354 | 0.00781 | 0.705 (0.318 to 1.092) |

34. For an overview, make a fourth chart named `B cells, 14 signalling markers`: tick all 14 `B cells …` columns, choose **Paired (before / after)**, tick **Tests**, open **Figure** and set **Width mm** 180 and **Height mm** 200. Each column gets its own panel. **Save PNG** exports the figure. The panels are, row by row, pp38, pBtk, pPlcg2; pErk, pS6, pNFkB; pStat5, pAkt, pStat1; pSHP2, pZap70, pStat3; pSlp76, pLat.

![All 14 signalling markers in B cells](img/cytof-bcrxl/27-chart-bcell-all.png)

The paired t-test results for the 14 markers (mean median counts, BCR-XL against Reference; p is the paired t-test):

| Marker | BCR-XL | Reference | p |
| --- | --- | --- | --- |
| pS6 | 123.2 | 8.66 | 2.5e-5 |
| pPlcg2 | 31.77 | 4.92 | 6.5e-4 |
| pErk | 11.72 | 1.47 | 9.2e-4 |
| pAkt | 49.43 | 26.97 | 1.9e-4 |
| pZap70 | 1.41 | -0.16 | 2.1e-4 |
| pSHP2 | -0.276 | -0.330 | 0.0023 |
| pNFkB | 8.16 | 17.00 | 5.9e-5 (lower after BCR-XL) |
| pBtk | 0.77 | 2.95 | 1.2e-4 (lower after BCR-XL) |
| pp38 | 0.20 | 2.99 | 0.016 (lower after BCR-XL) |
| pStat3 | 0.92 | 0.52 | 0.051 |
| pLat | 2.11 | 1.49 | 0.12 |
| pStat5 | -0.175 | -0.233 | 0.19 |
| pStat1 | 1.30 | 0.63 | 0.22 |
| pSlp76 | 1.96 | 2.06 | 0.82 |

p values are not corrected for the 14 tests. With 8 pairs the exact Wilcoxon test cannot go below 0.00781 and reaches it for every marker where all 8 pairs go the same way.

---

## Part 4. Make a figure and save the project

35. Open **Layout** and press **Create layout from current gating plot**. A page appears with one plot, titled with the sample name. Use the sample menu at the top to show `PBMC8_30min_patient3_BCR-XL`.
36. Select the plot. In the inspector set **Population** to `DNA+ cells`, **X axis** to `UMAP 1_1` and **Y axis** to `UMAP 1_2`, so that the plot is the UMAP of that donor.
37. In the **Add to page** list, use the **Chart…** menu to add `B cells pS6`, `Monocytes pS6` and `CD4 T cells pS6`, and press **Text** twice to add a title and a note. Select each item and set its position and size in the inspector (**X**, **Y**, **W** and **H**, in page units on the A4 landscape page). For example: the three charts 250 x 220 at (300, 90), (556, 90) and (300, 330); the title text 770 x 24 at (36, 50); the note 250 x 100 at (556, 330). Items you size by hand stay where you put them when you add more items. The UMAP plot is 250 x 250 at (36, 90).

![The finished layout page](img/cytof-bcrxl/28-layout-page.png)

![The layout editor](img/cytof-bcrxl/29-layout-editor.png)

38. Press **Export**. The menu offers **All pages as PDF (this sample)**, **This page as SVG**, **This page as PNG**, **Copy page as PNG**, **All pages, all samples as one PDF** and **All pages, all samples as PNG zip**, with a **Resolution** (150, 300 or 600 dpi) and **PNG covers** (Content only or Whole page). Choose **All pages as PDF (this sample)** (about 200 KB) or **This page as PNG** (300 dpi).

![The export menu](img/cytof-bcrxl/30-export-menu.png)

39. Save the project with Ctrl+S (or **Save project…**). It is one `.flowstate` file that holds the files, groups, transforms, gates, analyses, tables, charts and layouts (about 22.6 MB here). Browsers that can write to a chosen file ask where; others save a copy to Downloads and say so ("Saved a copy to Downloads (Untitled.flowstate)"). The project is also autosaved in the browser, and the status bar shows "Autosaved just now".

> After you reopen a project or reload the page, FlowSOM and UMAP are recomputed from their saved settings and seeds, clustering first. Until a run is ready, the cluster populations in the **Gating** tree show "computing…" and cluster columns in **Tables** show "—" with "Waiting for FlowSOM 1". Wait until the runs in **Analysis** show **Done**; the values then fill in by themselves.

---

## What you found

- **B cells respond most.** In B cells, BCR-XL raises median pS6 about 14-fold (123 against 8.7 ion counts, paired t-test p = 2.5e-5, all 8 donors), pPlcg2 about 6-fold (31.8 against 4.9, p = 6.5e-4), pErk about 8-fold (11.7 against 1.5, p = 9.2e-4) and pAkt about 1.8-fold (49 against 27, p = 1.9e-4). pZap70 and pSHP2 rise slightly. These are the signalling steps downstream of the B-cell receptor.
- **Monocytes respond with pS6.** Median pS6 in the monocyte cluster rises from 0.11 to 10.8 counts (paired t-test p = 2.7e-4), about a tenth of the size of the B-cell change.
- **T cells barely change.** Median pS6 in CD4 T cells differs by only 0.7 counts (0.50 against -0.20) and in CD8 T cells (1.26 against -0.09) by about 1.3. The CD4 difference is consistent across donors (paired t-test p = 0.0035) but around 160 times smaller than in B cells, and far below the monocyte change, so for practical purposes T cells do not respond.
- **Not every marker went up.** pNFkB, pBtk and pp38 have lower medians in the BCR-XL samples (pNFkB 8.2 against 17.0 counts, pBtk 0.8 against 3.0, pp38 0.2 against 3.0, in all or nearly all donors). This is in the data, not in the clustering: the cell-type labels from the original authors' manual gating, which come with the HDCytoData copy of this data set, give the same picture. In their IgM+ B cells, on the arcsinh scale, pNFkB falls by 0.63, pBtk by 0.36 and pp38 by 0.46 (paired t-test p = 0.0003, 0.0003 and 0.012), while pS6 rises by 2.5, pPlcg2 by 1.7 and pErk by 1.3. Strong cross-linking for 30 minutes switches some pathways on and leaves others below their resting level. The decreases are small in absolute terms, a few ion counts, so they need replicate experiments before they mean much on their own.
- pStat1, pStat3, pStat5, pSlp76 and pLat do not change significantly.

## Next steps

- Repeat the clustering with more metaclusters (for example 20) or turn on **Consensus metaclustering** and see which of your cell types split.
- Compare the 14 signalling markers in monocytes and CD4 T cells with the same table and chart steps; use **Space: scale (as displayed)** to test on the arcsinh scale.
- Add pp38, pBtk and pNFkB medians for every cell type to the table and look at the donors one by one, to find out whether the lower values in BCR-XL come from a few donors or from all of them.
- Compare the cluster frequencies with the **Metacluster frequency by sample** bars under the heatmap in **Analysis**, which can also be exported as CSV.
- Use **Layout > All pages, all samples as one PDF** to export a page for each of the 16 samples.
