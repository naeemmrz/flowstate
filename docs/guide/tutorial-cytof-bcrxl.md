# Tutorial: which cells respond to B-cell receptor cross-linking? (mass cytometry)

This tutorial takes the original FCS files of a published mass cytometry (CyTOF) experiment through a complete analysis in FlowState. You look at the raw files, clean them with gates, label the samples, cluster the cells with FlowSOM and UMAP, name the cell types, and test which cell types change their signalling after stimulation. Every number and screenshot below comes from a real run of the app.

You need about an hour and no previous FlowState experience. If you have used FlowJo or Cytobank, the vocabulary will be familiar.

## The data set

- **Source.** Bodenmiller B. et al., "Multiplexed mass cytometry profiling of cellular states perturbed by small-molecule regulators", *Nature Biotechnology* 30, 858-867 (2012), doi:10.1038/nbt.2317. The files are the ones used in the CyTOF workflow of Nowicka M. et al., *F1000Research* 6:748 (2017), doi:10.12688/f1000research.11622.3.
- **Samples.** Peripheral blood mononuclear cells (PBMCs) from 8 healthy donors. Each donor was measured twice: after 30 minutes with a B-cell receptor cross-linker (**BCR-XL**) and left unstimulated (**Reference**). That makes 16 files and 172,791 cells. The files are named `PBMC8_30min_patient<N>_<BCR-XL|Reference>.fcs`. The samples were barcoded, pooled, stained, run together and then separated again ("debarcoded"), so each file holds one sample.
- **What was measured.** 35 parameters per cell: `Time` and `Cell_length`, 10 lineage markers (CD3, CD45, CD4, CD20, CD33, CD123, CD14, IgM, HLA-DR, CD7), 14 signalling markers (pNFkB, pp38, pStat5, pAkt, pStat1, pSHP2, pZap70, pStat3, pSlp76, pBtk, pPlcg2, pErk, pLat, pS6), 7 barcode channels (BC1 to BC7) and two DNA intercalator channels (DNA-1 and DNA-2). The values are raw ion counts (untransformed "dual counts").
- **The question.** Which cell types respond to BCR cross-linking, and in which signalling markers?

The files carry no information about condition or donor except in their names. You add that information yourself in Part 2, from a small table.

## What you need

- FlowState, in a browser or as the desktop app.
- The 16 FCS files and the sample table. Run `scripts/fetch-demo-data.sh` (they land in `demo/datasets/cytof_bcrxl/`, together with `sample_table.csv`), or download the release asset `flowstate-demo-data.zip`, which contains the same files. The files were obtained from the authors' download page.
- A computer with several cores. On a 16-core computer FlowSOM takes about 7 seconds and UMAP about 70 seconds.

> The quick way in. On an empty **Workspace**, **Try with sample data** loads these 16 files into a group called `cytof` with the **Condition** and **Patient** tags already attached (it also loads three conventional flow cytometry files into a group called `conventional_facs`). This tutorial teaches the real route instead, because it is the one you will use with your own files: **Import FCS files…**, then **Sample table…**.

---

## Part 1. Look at the raw files

### Import the files

1. Open the **Workspace** view. Press **Import FCS files…** (or drop all 16 files on the page) and select the 16 files. They import in a few seconds and the status column of each row shows **ready**. The footer reads "16 samples · 172,791 events". The **Cytometer** column shows `DVSSCIENCES-CYTOF-5.1.559`, the `$CYT` keyword of the files.

![The workspace after importing the 16 files](img/cytof-bcrxl/01-import.png)

2. Click `PBMC8_30min_patient2_BCR-XL`. The **Inspector** on the right shows the sample: 16,675 events, FCS 3.0, 35 parameters. Scroll to **Parameters**. FlowState has classified the 35 channels: `Time` as **time**, `Cell_length` as **other**, and every metal channel as **mass** (for example "CD3 mass", "pS6 mass"). The number after the dot is the range recorded in the file (`$PnR`). Classifying a channel as mass is what gives it the mass cytometry defaults used below.

![The Parameters list of a CyTOF file](img/cytof-bcrxl/02-inspector-parameters.png)

3. Scroll on to **Keywords** to see everything the file says about itself (instrument `$CYT`, date `20-Feb-2012`, the `$P..` entries for each channel). There is no `Condition` or `Patient` keyword; the names of the files are the only record.

![The Keywords of a CyTOF file](img/cytof-bcrxl/03-inspector-keywords.png)

### The default scale: arcsinh with cofactor 5

Mass cytometry values are counts with many zeros and a wide range. The standard display for them is the inverse hyperbolic sine, `arcsinh(x / 5)` ("cofactor 5"), which is linear near zero and logarithmic above about 5 counts.

4. Open **Compensate** and click the **Transforms** tab. There is no compensation to do for mass cytometry ("No matrix in these files"). Look at the **In PBMC8_30min_patient2_BCR-XL** column: every marker, barcode and DNA channel is **Arcsinh** with **Cofactor** 5, marked "built-in default". `Time` and `Cell_length` are **Linear**. So there is nothing to set: the default is already the standard CyTOF display. (The **Preset…** menu offers **CyTOF asinh 5**, **Biexponential (standard)**, **Logicle auto-W** and **Log 4.5 decades** if you want to change every channel at once; to try another cofactor, type it in a parameter's **Cofactor** box.)

![Default transforms of a CyTOF file](img/cytof-bcrxl/04-transforms-default.png)

Gates keep selecting the same events when you change a scale later, because each gate remembers the scale it was drawn on.

### Plot the quality channels

5. Open **Gating** and click `PBMC8_30min_patient2_BCR-XL` in the sample list. Click **1 plot** in the toolbar to get one large plot. Press `X`, type `Time` and press Enter; press `Y`, type `Cell_length` and press Enter. The events are spread evenly along `Time` (about 0 to 2.4 million) with a few short pauses, and `Cell_length` runs from about 10 to 67 with a median of 34. Nothing in the run needs to be cut out.

![Time against Cell_length](img/cytof-bcrxl/05-raw-time-cell-length.png)

6. Set the axes to `DNA-1` and `DNA-2`. The events form one diagonal cloud: cells with a lot of iridium DNA stain in both channels. A sparse tail of events with little DNA runs down to the lower left; these are debris and fragments.

![DNA-1 against DNA-2](img/cytof-bcrxl/06-raw-dna.png)

7. Set the axes to `BC1` and `BC7`. The barcode channels show what "already debarcoded" means. Each sample carries a code of three of the seven channels: in this file BC1, BC6 and BC7 are high (around 1,000 counts) and BC2 to BC5 are near zero, so every cell sits in one tight cloud at the top right. Look at `BC3` against `BC4` to see the near-zero channels. After debarcoding, the barcode channels carry no further information for this analysis.

![BC1 against BC7](img/cytof-bcrxl/07-raw-barcodes.png)

---

## Part 2. Label the samples

### Attach the sample table

The sample table is a CSV or TSV with one row per sample. FlowState matches the rows to the samples by file name and turns every other column into a **tag** column. The one for this data set is `sample_table.csv`:

```
file,Condition,Patient
PBMC8_30min_patient1_BCR-XL.fcs,BCR-XL,P1
PBMC8_30min_patient1_Reference.fcs,Reference,P1
...
```

8. In the **Workspace**, press **Sample table…** and choose `sample_table.csv`. A message says "Added Condition, Patient to 16 samples".
9. The tag columns sit at the right end of the table, next to **Status**. If your window is narrow, scroll the table to the right. You see a **# CONDITION** column (BCR-XL or Reference) and a **# PATIENT** column (P1 to P8). Click any sample to see its two tags in the Inspector under **Tags**; you can edit them there.

![The Condition and Patient tags](img/cytof-bcrxl/08-sample-table-tags.png)

### One group per condition

Groups matter in FlowState: gates, tables and charts follow groups. Here the two groups are also the two sides of every comparison later on, and the `Patient` tag pairs each BCR-XL sample with its Reference sample.

10. Above the group list, click the first small icon, **Create group from a keyword rule**. In the dialog "New group from a rule", set **Samples whose** to **Tag Condition**, then tick **One group per value** (the dialog lists the values "BCR-XL, Reference"). The dialog previews the result: "16 samples match in 2 groups · 16 samples will move". Click **Create 2 groups and move 16 samples**.

![The rule dialog with One group per value ticked](img/cytof-bcrxl/09-group-rule.png)

You now have two groups with 8 samples each, **BCR-XL** and **Reference**; the empty **All samples** group stays as it was. Click **All groups** to see all 16 samples. A rule can use keywords as well as tags, and files you import later that match the rule join the right group automatically.

![The two groups](img/cytof-bcrxl/10-groups.png)

---

## Part 3. Clean up with gates

The authors had already pre-gated the cells, so almost everything in a file should be an intact, single, CD45-positive cell. You still check it, and you use the cleaned population as the input for everything after.

Gates belong to a group, so you draw them once on a sample of the BCR-XL group and copy them to the Reference group.

### Intact cells

11. Open **Gating**, click `PBMC8_30min_patient2_BCR-XL` and **1 plot**, and set the axes to `DNA-1` (X) and `DNA-2` (Y).
12. Choose the rectangle tool (the second icon in the toolbar, shortcut `R`) and drag a rectangle over the upper right of the cloud. Press Enter to accept the proposed name, then rename the gate: change **Name** in the Inspector to `Intact cells` and press Enter. For exact edges, type them into the **Geometry** boxes: **DNA-1(Ir191)Dd min** `25` and **DNA-2(Ir193)Dd min** `40`, and leave the two max boxes empty. (They say "+∞ (no maximum)".)

In this sample the gate holds **16,412 of 16,675 events (98.4 % of parent)**.

![The Intact cells gate](img/cytof-bcrxl/11-gate-intact.png)

### Single cells

Two cells that stick together give a longer pulse (`Cell_length`) and more DNA than one.

13. Double-click `Intact cells` in the **Populations** tree. The plot now shows that population. Set the axes to `Cell_length` (X) and `DNA-1` (Y) and draw a rectangle. Rename it `Singlets` and set **Cell_length min** `15` and **Cell_length max** `60`. Clear both DNA-1 boxes (select the text and delete it) so that the gate looks at `Cell_length` only.

The gate holds **16,223 events, 98.8 % of its parent**. The tree now shows `Singlets` below `Intact cells`.

![The Singlets gate](img/cytof-bcrxl/12-gate-singlets.png)

### CD45-positive cells

14. Double-click `Singlets` in the tree, set the axes to `CD45` (X) and `DNA-1` (Y) and draw a rectangle. Rename it `CD45+`, set **CD45(In115)Dd min** to `10` and clear the DNA-1 boxes.

The gate holds **16,162 events, 99.6 % of parent** (96.9 % of all events in the file). Nearly every event is CD45-positive, as the pre-gating promised.

![The CD45+ gate](img/cytof-bcrxl/13-gate-cd45.png)

### Copy the gates to the other group

15. Click `Intact cells` in the tree and press Ctrl+C (it copies the gate with its children). Click `PBMC8_30min_patient2_Reference` in the sample list and press Ctrl+V. A message says "Pasted Intact cells and 2 child gates into All events". From now on every sample of both groups has the three populations.

Events that survive the three gates, in all 16 samples:

| Population | Events | % of all events |
| --- | --- | --- |
| All events | 172,791 | 100 |
| Intact cells | 169,779 | 98.26 |
| Singlets | 167,704 | 97.06 |
| CD45+ | 167,124 | 96.72 |

Per sample, between 95.5 % and 98.6 % of the events survive (for example 16,162 of 16,675 in `PBMC8_30min_patient2_BCR-XL`, 2,735 of 2,838 in `PBMC8_30min_patient1_BCR-XL`). Only about 3 % of the events are removed, which is what you expect from files that were pre-gated. Everything below uses the **CD45+** population, 167,124 cells.

### Biaxial plots

Three pairs of markers show the main lineages. Double-click `CD45+` in the tree of `PBMC8_30min_patient2_BCR-XL` and look at each pair (all 16,162 events of the sample are plotted).

16. `CD3` against `CD20`: T cells are CD3-high and CD20-negative (the dense band near CD20 = 0); a smaller group of B cells is CD20-high and CD3-negative.

![CD3 against CD20](img/cytof-bcrxl/14-biaxial-cd3-cd20.png)

17. `CD4` against `CD7`: a CD4-negative column at 0, which holds CD8 T cells, NK cells and the myeloid cells, and a cloud of CD4-positive cells at tens to a few hundred counts.

![CD4 against CD7](img/cytof-bcrxl/15-biaxial-cd4-cd7.png)

18. `CD33` against `CD14`: most cells are negative for both; a minority of myeloid cells is CD33-positive, and some are also CD14-positive.

![CD33 against CD14](img/cytof-bcrxl/16-biaxial-cd33-cd14.png)

Manual gating of every population would take a long time with 10 lineage markers. The next part finds the populations by clustering.

---

## Part 4. Find cell types by clustering

### FlowSOM on the 10 lineage markers

19. Open **Analysis** and click the **FlowSOM** card. The form has three columns: samples and populations, parameters, settings.
20. **Samples and populations.** Set **Population for all samples** to `/Intact cells/Singlets/CD45+`. Both groups, **BCR-XL** and **Reference**, are ticked already (8/8 each), so all 16 samples are used.
21. **Parameters.** Press **None**, then tick the 10 lineage markers: CD3, CD45, CD4, CD20, CD33, CD123, CD14, IgM, HLA-DR and CD7. Do not tick signalling markers, barcodes or DNA channels; the clusters should describe cell types, not signalling state. Each ticked marker's scale menu already reads **Workspace (asinh(x/5))**, the arcsinh cofactor 5 from Part 1; leave it.
22. **Settings.** Leave **Events per sample** at 200000 (all events are used). Set **Seed** to `42`, **Grid width** to `10`, **Grid height** to `10` and **Metaclusters** to `12`. Leave **Passes** at 10 and **Consensus metaclustering** off.

![The FlowSOM form](img/cytof-bcrxl/17-flowsom-form.png)

The bar at the bottom of the form reads "10 parameters · 172,791 events · est. 3 s to 7 s".

23. Press **Run**. It finishes in about **7 s** (7.2 s in the run list) and uses **167,124 events** from 16 samples. The inspector records the run: seed 42, events used 167,124, time 7.2 s. The results appear below the run list: a plot coloured by cluster, the cluster sizes and the FlowSOM tree.

![FlowSOM results](img/cytof-bcrxl/18-flowsom-results.png)

| Setting | Value |
| --- | --- |
| Population | /Intact cells/Singlets/CD45+, all 16 samples |
| Parameters | CD3, CD45, CD4, CD20, CD33, CD123, CD14, IgM, HLA-DR, CD7 (arcsinh, cofactor 5) |
| Events | 167,124 (all) |
| Grid, passes, metaclusters | 10 x 10, 10, 12 |
| Seed | 42 (the same seed and inputs always give the same clusters) |
| Time | 7.2 s (16-core compute node) |

### Read the clusters with the heatmap

24. Scroll to **Cluster phenotypes**. Click **Min-max** and tick **Values**. Each row is a metacluster (its id and share of events at the left); each column is a marker; the number is the median of that marker in the cluster, scaled from 0 (lowest cluster) to 1 (highest cluster). **Order by similarity** keeps similar rows together.

![Heatmap of the 12 metaclusters](img/cytof-bcrxl/19-heatmap.png)

The values (min-max scaled medians) and what they say:

| Cluster | Share | CD3 | CD4 | CD7 | CD20 | IgM | CD33 | CD14 | HLA-DR | CD123 | CD45 | Reads as |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 17.1 % | .11 | .00 | **1.00** | .00 | .00 | .00 | .02 | .07 | .00 | .81 | CD3-low, CD7+: NK cells |
| 6 | 16.0 % | .90 | .01 | .88 | .00 | .01 | .00 | .01 | .07 | .00 | .90 | CD3+ CD4- CD7+ T cells |
| 4 | 15.8 % | .59 | .02 | .02 | .01 | .00 | .02 | .06 | .04 | .01 | .91 | CD3+ CD4- CD7-low T cells |
| 8 | 0.3 % | .83 | .14 | .90 | .62 | .13 | .09 | .25 | .73 | .01 | 1.00 | CD3+ and CD20+ together: probably a few T-B cell pairs |
| 9 | 23.8 % | **1.00** | **1.00** | .82 | .01 | .01 | .00 | .00 | .03 | .00 | .89 | CD4 T cells |
| 11 | 8.9 % | .98 | .87 | .07 | .03 | .00 | .00 | .00 | .00 | .00 | .93 | CD4 T cells, CD7-low |
| 2 | 1.2 % | .00 | .01 | .06 | .01 | .00 | .00 | .01 | .01 | .01 | .00 | everything negative, CD45 lowest: CD45-low events |
| 12 | 0.7 % | .11 | .01 | .01 | .00 | .01 | .02 | .08 | .12 | **1.00** | .35 | CD123+, HLA-DR-negative, CD45-low: basophil-like cells |
| 3 | 3.7 % | .06 | .01 | .00 | **1.00** | **1.00** | .23 | .02 | .94 | .02 | .84 | B cells (CD20+ IgM+ HLA-DR+) |
| 5 | 2.2 % | .08 | .01 | .00 | .85 | .10 | .12 | .04 | .80 | .01 | .82 | B cells without IgM (CD20+ HLA-DR+) |
| 7 | 8.1 % | .40 | .27 | .01 | .01 | .01 | .37 | .50 | .91 | .06 | .90 | HLA-DR+ myeloid cells with moderate CD14 and CD33 |
| 10 | 2.0 % | .57 | .36 | .06 | .01 | .01 | **1.00** | **1.00** | **1.00** | .67 | .93 | CD33+ CD14+ HLA-DR+: monocytes |

Cluster sizes are 28,552 / 2,088 / 6,221 / 26,454 / 3,759 / 26,809 / 13,526 / 579 / 39,805 / 3,288 / 14,797 / 1,246 events for clusters 1 to 12. Two things to keep in mind. First, CD8 was not measured, so there is no CD8 label: the CD3+ CD4- T cells (clusters 4 and 6) are mostly CD8 T cells. Second, CD7 separates NK cells (CD3-low, CD7-high) from T cells, so a map with fewer metaclusters merges NK cells into the CD8 T cells (try 10 metaclusters to see this).

### Merge clusters that are the same cell type

Clusters 3 and 5 are both B cells, clusters 9 and 11 are both CD4 T cells, and clusters 4 and 6 are both CD3+ CD4- T cells. They are better treated as one cell type each.

25. Scroll to **Merge metaclusters**. Tick **3** and **5** and press **Merge metaclusters**. Do the same for **9** and **11**, and for **4** and **6**. The note reads "Merged so far: 3+5, 4+6, 9+11." The merged cluster keeps the lowest id, so you now have clusters 1, 2, 3, 4, 7, 8, 9, 10 and 12. (One undo restores a split.)

![The heatmap after merging](img/cytof-bcrxl/20-heatmap-merged.png)

The merged clusters hold 9,980 events (6.0 %, id 3), 53,263 events (31.9 %, id 4) and 54,602 events (32.7 %, id 9). The others keep their sizes: 1 = 28,552 (17.1 %), 2 = 2,088 (1.2 %), 7 = 13,526 (8.1 %), 8 = 579 (0.3 %), 10 = 3,288 (2.0 %), 12 = 1,246 (0.7 %).

### Turn the clusters into gates

26. In **Gates from clusters** set **Inside** to `/Intact cells/Singlets/CD45+` and press **Make gates from clusters**. FlowState reports "18 cluster gates created in groups BCR-XL, Reference inside /Intact cells/Singlets/CD45+" (9 clusters in each of the 2 groups). They show up as populations in **Gating**, can be used in tables, and can be chosen as the population of any analysis.

![Gates from clusters](img/cytof-bcrxl/21-gates-from-clusters.png)

27. Open **Gating**. Under `CD45+` you find one gate per cluster, with an automatic name built from the markers that are high: "MC1 CD7+ CD3-", "MC2 CD45- CD3-", "MC3 IgM+ CD20+ HLA-DR+ CD7- CD3-", "Metacluster 4", "MC7 CD14+ HLA-DR+ CD33+ CD7-", "MC8 CD20+ HLA-DR+ CD45+", "MC9 CD4+", "MC10 CD33+ CD123+ CD14+ CD7-" and "MC12 CD123+ CD45- CD7-". Rename each gate to its cell type: click it in the tree and change **Name** in the Inspector. Do it once in a BCR-XL sample and once in a Reference sample, because each group has its own gates:

| Cluster | Automatic name | Name |
| --- | --- | --- |
| 1 | MC1 CD7+ CD3- | NK cells |
| 2 | MC2 CD45- CD3- | CD45-low |
| 3 | MC3 IgM+ CD20+ HLA-DR+ CD7- CD3- | B cells |
| 4 | Metacluster 4 | CD8 T cells |
| 7 | MC7 CD14+ HLA-DR+ CD33+ CD7- | CD14-low myeloid |
| 8 | MC8 CD20+ HLA-DR+ CD45+ | CD3+ CD20+ events |
| 9 | MC9 CD4+ | CD4 T cells |
| 10 | MC10 CD33+ CD123+ CD14+ CD7- | Monocytes |
| 12 | MC12 CD123+ CD45- CD7- | Basophils |

("CD8 T cells" is shorthand: CD8 itself was not measured, so this population is the CD3+ CD4- T cells.)

In `PBMC8_30min_patient2_BCR-XL` (16,162 CD45+ events) the tree then reads: NK cells 2,765 (17.1 %), CD45-low 182 (1.13 %), B cells 393 (2.43 %), CD8 T cells 6,473 (40.1 %), CD14-low myeloid 545 (3.37 %), CD3+ CD20+ events 35 (0.22 %), CD4 T cells 5,306 (32.8 %), Monocytes 364 (2.25 %), Basophils 99 (0.61 %). Percentages in the tree are of the parent, `CD45+`. In the Reference sample of the same donor, `PBMC8_30min_patient2_Reference` (16,150 CD45+ events), NK cells are 1,678 (10.4 %), B cells 724 (4.48 %), CD8 T cells 5,062 (31.3 %), CD14-low myeloid 1,289 (7.98 %) and CD4 T cells 6,541 (40.5 %).

![The renamed cell-type gates](img/cytof-bcrxl/22-gating-tree-named.png)

### UMAP on the same markers

28. Back in **Analysis**, click the **UMAP** card. Set the form up like the FlowSOM one: **Population for all samples** `/Intact cells/Singlets/CD45+`, press **None**, tick the same 10 lineage markers. Under **Settings** set **Events in total** to `48000`, which the form describes as "Split across the 16 samples: up to 3,030 each", and **Seed** to `42`. Leave **Neighbours** at 15, **Min distance** at 0.1 and **Epochs** empty (automatic).

![The UMAP form](img/cytof-bcrxl/23-umap-form.png)

29. Press **Run**. The form estimated "40 s to 85 s"; the run took **1 min 12 s** and embedded **47,773 events** of the 167,124 (the two smallest samples contribute all their events). The plot shows 40,000 of them at a time.

| Setting | Value |
| --- | --- |
| Population | /Intact cells/Singlets/CD45+, all 16 samples |
| Parameters | the same 10 lineage markers, arcsinh cofactor 5 |
| Events | 48,000 requested, 47,773 used (up to 3,030 per sample) |
| Neighbours, min distance, epochs | 15, 0.1, automatic |
| Seed | 42 |
| Time | 1 min 12 s |

![UMAP of the 16 samples](img/cytof-bcrxl/24-umap-plain.png)

30. **Colour by cluster.** Set **Colour** to **FlowSOM 1 (clusters)**. The islands of the map are the cell types: the island at the top right is the B cells (cluster 3), the large light-green region at the top left the CD4 T cells (cluster 9), the orange region at the bottom the NK cells (cluster 1), the yellow band in the middle the CD3+ CD4- T cells (cluster 4), and the pink and purple region on the right the myeloid cells (clusters 7 and 10).

![UMAP coloured by FlowSOM cluster](img/cytof-bcrxl/25-umap-clusters.png)

31. **Colour by a lineage marker.** Set **Colour** to **CD20(Sm147)Dd · CD20**. Only the top-right island lights up, which confirms it as the B cells. Try **CD3(110:114)Dd · CD3** as well: it lights up the T-cell regions (top left and the middle band) and leaves the B cells, the NK cells at the bottom and the myeloid cells dark.

![UMAP coloured by CD20](img/cytof-bcrxl/26-umap-cd20.png)

![UMAP coloured by CD3](img/cytof-bcrxl/27-umap-cd3.png)

32. **Colour by pS6.** The embedding was computed on lineage markers only, so you can colour it by a signalling marker without circularity. Set **Colour** to **pS6(Yb172)Dd · pS6**. With **Sample** on **All samples** the two conditions are mixed.

![UMAP coloured by pS6, all samples](img/cytof-bcrxl/28-umap-ps6-all.png)

To compare conditions, pick one donor's two samples in turn: set **Sample** to `PBMC8_30min_patient3_BCR-XL`, then to `PBMC8_30min_patient3_Reference`. The colour scale is on the arcsinh scale of pS6 (0, 10, 100 counts); read the legend under the plot. The colour menu offers markers and cluster labels but not the Condition tag, so the **Sample** menu is how you split by condition here; the tables and charts below give the numbers.

![pS6 in donor P3, BCR-XL](img/cytof-bcrxl/29-umap-ps6-bcrxl.png)

![pS6 in donor P3, Reference](img/cytof-bcrxl/30-umap-ps6-reference.png)

In the BCR-XL sample the B-cell island (top right) is bright yellow-green, and in the Reference sample it is dark teal and purple. The myeloid region on the right is also greener after BCR-XL; the T-cell regions on the left stay dark in both.

---

## Part 5. Measure signalling per cell type

### Cell-type frequencies

33. Open **Tables**. Press **Create counts and % parent table**. You get a table with one row per sample and a **Count** and a **% of parent** column for every population. Rename it in the Inspector (**Table** box) to `Cell-type frequencies`. The **Group** column shows which group each sample belongs to.

![Frequency table](img/cytof-bcrxl/31-table-frequencies.png)

The mean percentage of CD45+ cells in each population (mean of the 8 samples of each group; BCR-XL / Reference):

| Population | BCR-XL | Reference |
| --- | --- | --- |
| NK cells | 19.8 % | 14.5 % |
| CD8 T cells | 32.8 % | 29.5 % |
| CD4 T cells | 30.8 % | 34.5 % |
| B cells | 4.8 % | 7.5 % |
| CD14-low myeloid | 7.4 % | 9.8 % |
| Monocytes | 2.2 % | 1.8 % |
| CD45-low | 1.25 % | 1.26 % |
| Basophils | 0.76 % | 0.64 % |
| CD3+ CD20+ events | 0.26 % | 0.47 % |

> Read frequencies with care. The clusters were defined on lineage markers, and the stimulation can shift the level of some of those markers, so a cell can move between neighbouring clusters. The B cells, for example, are 4.8 % of CD45+ cells after BCR-XL and 7.5 % in the Reference samples; part of that difference may be cells whose CD20 or HLA-DR changed. Use the frequencies to describe the clusters, and use the signalling medians below, which are per cell type, for the biology.

### Median signalling per cell type and sample

34. Press **+** (New blank table) next to **Tables** and rename the new table `Signalling medians`.
35. Press **Add several…**. In the dialog "Add columns", tick the population **B cells**, the statistic **Median** and the 14 signalling parameters pNFkB, pp38, pStat5, pAkt, pStat1, pSHP2, pZap70, pStat3, pSlp76, pBtk, pPlcg2, pErk, pLat and pS6. The dialog says "14 new columns". Leave **Space** on **data** (ion counts) and press **Add 14 columns**.

![The Add columns dialog](img/cytof-bcrxl/32-add-columns.png)

36. Press **Add several…** again: tick **Monocytes**, **CD4 T cells**, **CD8 T cells** and **NK cells**, the statistic **Median** and the parameter **pS6** ("4 new columns"). Press **Add 4 columns**. The table now has 18 columns.
37. Give the columns short names. In the Inspector, under **COLUMNS**, type a name into each **Label of column** box and press Enter: `B cells pNFkB`, `B cells pp38`, and so on, then `NK cells pS6`, `CD8 T cells pS6`, `CD4 T cells pS6` and `Monocytes pS6` (the cell-type columns come in this order). The charts reuse these names.

![Median signalling per sample](img/cytof-bcrxl/33-table-signalling.png)

The table has 16 rows, one per sample. The medians are in data units, ion counts. For example, median pS6 in B cells:

| Patient | BCR-XL | Reference |
| --- | --- | --- |
| P1 | 183.9 | 5.137 |
| P2 | 103.8 | 5.181 |
| P3 | 128.8 | 7.385 |
| P4 | 144.5 | 10.11 |
| P5 | 138.6 | 6.08 |
| P6 | 80.04 | 3.601 |
| P7 | 109.3 | 6.541 |
| P8 | 79.91 | 8.133 |

Mean over patients: 121.1 (BCR-XL) against 6.52 (Reference), about 19-fold. The median of an ion-count distribution does not change under arcsinh, but the mean and the paired tests do; the **Space** setting "scale (as displayed)" gives the same columns on the arcsinh scale if you prefer to test there.

### Paired charts

Each patient has one BCR-XL and one Reference sample, so the right comparison is paired by patient.

38. In **Tables**, open **Signalling medians** and click the **Charts** tab, then **New chart**. Type `B cells pS6` in the **Chart name** box. Open **Columns (…)**, untick `B cells pNFkB` and tick `B cells pS6`, then press Esc. Set **Chart type** to **Paired (before / after)**. The groups are **BCR-XL** and **Reference** (the **Group** menu is the grouping). Tick **Tests** under **Statistics** and, in **Paired by**, choose **Paired by: tag Patient**.

FlowState suggests a pairing key when you choose the paired chart type, but it may suggest a keyword that is not a patient identifier (for these files it picks `GUID`, which is the same in every file, and says "Pairing by GUID is not one-to-one"). Choose **Paired by: tag Patient** yourself.

![Median pS6 in B cells, paired by patient](img/cytof-bcrxl/34-chart-bcell-ps6.png)

The statistics table under the chart lists both paired tests:

| Test | Statistic | df | p | Difference (BCR-XL minus Reference) |
| --- | --- | --- | --- | --- |
| Paired t-test (two-sided) | t = 9.26 | 7 | **3.5e-5** | 114.6 (95 % CI 85.34 to 143.8), Hedges g = 2.91 |
| Wilcoxon signed-rank (exact), two-sided | 0 | | **0.00781** | 113.8 (95 % CI 85.2 to 150.1) |

All 8 patients go the same way, so the exact Wilcoxon test gives its smallest possible p for 8 pairs, 0.00781. The bracket shows `****`.

39. Make two more charts the same way (**New chart**, name, columns, **Paired (before / after)**, **Paired by: tag Patient**, **Tests**): `Monocytes pS6` and `CD4 T cells pS6`.

![Median pS6 in monocytes](img/cytof-bcrxl/35-chart-monocytes-ps6.png)

![Median pS6 in CD4 T cells](img/cytof-bcrxl/36-chart-cd4-ps6.png)

| Cell type | pS6 BCR-XL (mean) | pS6 Reference (mean) | Paired t-test p | Wilcoxon p | Difference |
| --- | --- | --- | --- | --- | --- |
| B cells | 121.1 | 6.52 | 3.5e-5 | 0.00781 | 114.6 (85.34 to 143.8) |
| Monocytes | 11.38 | 1.18 | 7.1e-5 | 0.00781 | 10.2 (7.304 to 13.1) |
| CD4 T cells | 0.545 | -0.208 | 0.00398 | 0.00781 | 0.753 (0.330 to 1.175) |
| CD8 T cells | 1.184 | -0.123 | 0.00516 | 0.00781 | 1.306 (0.535 to 2.078) |
| NK cells | 0.541 | -0.201 | 0.0109 | 0.00781 | 0.742 (0.231 to 1.253) |

The last two rows come from charts you can make the same way.

40. For an overview, make a fourth chart named `B cells, 14 signalling markers`: tick all 14 `B cells …` columns, choose **Paired (before / after)** and **Paired by: tag Patient**, tick **Tests**, open **Figure** and set **Width mm** 180 and **Height mm** 200. Each column gets its own panel. **PNG**, **SVG** and **PDF** export the figure. The panels are, row by row, pNFkB, pp38, pStat5; pAkt, pStat1, pSHP2; pZap70, pStat3, pSlp76; pBtk, pPlcg2, pErk; pLat, pS6.

![All 14 signalling markers in B cells](img/cytof-bcrxl/37-chart-bcell-all.png)

The paired t-test results for the 14 markers (mean of the 8 median counts, BCR-XL against Reference; p is the paired t-test):

| Marker | BCR-XL | Reference | p |
| --- | --- | --- | --- |
| pS6 | 121.1 | 6.52 | 3.5e-5 |
| pPlcg2 | 30.13 | 4.79 | 4.9e-4 |
| pErk | 11.40 | 1.23 | 9.1e-4 |
| pAkt | 47.90 | 25.47 | 2.0e-4 |
| pZap70 | 1.27 | -0.12 | 1.3e-4 |
| pSHP2 | -0.283 | -0.327 | 0.0030 |
| pStat3 | 0.895 | 0.571 | 0.0475 |
| pNFkB | 7.90 | 18.43 | 1.3e-4 (lower after BCR-XL) |
| pBtk | 0.63 | 2.91 | 2.4e-5 (lower after BCR-XL) |
| pp38 | 0.155 | 3.44 | 0.016 (lower after BCR-XL) |
| pLat | 1.96 | 1.20 | 0.098 |
| pStat5 | -0.193 | -0.235 | 0.14 |
| pStat1 | 1.135 | 1.032 | 0.87 |
| pSlp76 | 1.81 | 2.08 | 0.52 |

p values are not corrected for the 14 tests. With 8 pairs the exact Wilcoxon test cannot go below 0.00781 and reaches it for every marker where all 8 pairs go the same way.

41. The three markers that fall are worth a chart of their own: `B cells, markers that fall` with the columns `B cells pNFkB`, `B cells pp38` and `B cells pBtk`, paired by patient, **Tests** on. All three are lower after BCR-XL in all 8 patients (every line slopes upwards from BCR-XL to Reference), which is why the exact Wilcoxon test gives 0.00781 for each.

![pNFkB, pp38 and pBtk in B cells](img/cytof-bcrxl/38-chart-bcell-fall.png)

---

## Part 6. Make a figure and save the project

42. Open **Gating**, click `PBMC8_30min_patient3_BCR-XL`, then open **Layout** and press **Create layout from current gating plot**. A page appears with one plot, titled with the sample name.
43. Select the plot. In the Inspector set **Population** to `CD45+`, and set both parameter menus (**X axis** and **Y axis**) to `UMAP 1_1` and `UMAP 1_2`, so that the plot is the UMAP of that donor.
44. In the **Add to page** list, use the **Chart…** menu to add `B cells pS6`, `Monocytes pS6` and `CD4 T cells pS6`, and press **Text** twice to add a title and a note (type the words into the **Text** box in the Inspector). Select each item and set its position and size in the Inspector (**X**, **Y**, **W** and **H**, in page units on the A4 landscape page). For example: the UMAP plot 250 x 250 at (36, 90); the charts 250 x 220 at (300, 90), (556, 90) and (300, 330); the title text 770 x 24 at (36, 50); the note 250 x 100 at (556, 330). Items you size by hand stay where you put them when you add more items.

![The finished layout page](img/cytof-bcrxl/40-layout-page.png)

![The layout editor](img/cytof-bcrxl/39-layout-editor.png)

45. Press **Export**. The menu offers **All pages as PDF (this sample)**, **This page as SVG**, **This page as PNG**, **Copy page as PNG**, **All pages, all samples as one PDF** and **All pages, all samples as PNG zip**, with a **Resolution** (150, 300 or 600 dpi) and **PNG covers** (Content only or Whole page). Choose **All pages as PDF (this sample)** (about 200 KB) or **This page as PNG** (300 dpi).

![The export menu](img/cytof-bcrxl/41-export-menu.png)

46. Save the project with Ctrl+S (or **Save project…**). It is one `.flowstate` file that holds the files, tags, groups, scales, gates, analyses, tables, charts and layouts (about 22.6 MB here). Browsers that can write to a chosen file ask where; others save a copy to Downloads and say so ("Saved a copy to Downloads (Untitled.flowstate)"). The project is also autosaved in the browser, and the status bar shows "Autosaved just now".

> After you reopen a project or reload the page, FlowSOM and UMAP are recomputed from their saved settings and seeds, FlowSOM first (about 7 s), then UMAP (about 70 s). Until a run is ready, the cluster populations in the **Gating** tree show "computing…" and cluster columns in **Tables** show "—". Wait until the runs in **Analysis** show **Done**; the values then fill in by themselves.

---

## What you found

- **B cells respond most.** In B cells, BCR-XL raises median pS6 about 19-fold (121 against 6.5 ion counts, paired t-test p = 3.5e-5, all 8 patients), pPlcg2 about 6-fold (30.1 against 4.8, p = 4.9e-4), pErk about 9-fold (11.4 against 1.2, p = 9.1e-4) and pAkt about 1.9-fold (47.9 against 25.5, p = 2.0e-4). pZap70 and pSHP2 rise slightly. These are the signalling steps downstream of the B-cell receptor.
- **Monocytes respond with pS6.** Median pS6 in the monocyte cluster rises from 1.2 to 11.4 counts (paired t-test p = 7.1e-5), about a tenth of the size of the B-cell change.
- **T cells and NK cells barely change.** Median pS6 in CD4 T cells differs by only 0.75 counts (0.55 against -0.21), in CD8 T cells (1.18 against -0.12) by about 1.3 and in NK cells by about 0.7. These small differences are consistent across patients (paired t-test p = 0.004, 0.005 and 0.011), but they are 90 to 150 times smaller than the change in B cells, so for practical purposes these cells do not respond.
- **Not every marker went up.** pNFkB, pBtk and pp38 have lower medians in the BCR-XL samples (pNFkB 7.9 against 18.4 counts, pBtk 0.6 against 2.9, pp38 0.16 against 3.4). All three are lower in the BCR-XL sample of all 8 patients (paired t-test: pNFkB p = 1.3e-4, pBtk p = 2.4e-5, pp38 p = 0.016). Strong cross-linking for 30 minutes switches some pathways on and leaves others below their resting level. The decreases are small in absolute terms, a few ion counts, so they need replicate experiments before they mean much on their own.
- pStat1, pStat5, pSlp76 and pLat do not change significantly (paired t-test). pStat3 rises very little (0.9 against 0.6 counts, p = 0.048), which does not survive a correction for 14 tests.

## Next steps

- Repeat the clustering with 10 metaclusters (NK cells then merge with the CD8 T cells) or with 20, or turn on **Consensus metaclustering**, and see which of your cell types split or merge.
- Add `pS6` medians for the **CD14-low myeloid** cluster, and the pNFkB, pBtk and pp38 medians for every cell type, to the table. Look at the patients one by one to find out whether the lower values in BCR-XL come from a few patients or from all of them.
- Test on the arcsinh scale by setting **Space** to "scale (as displayed)" in the **Add columns** dialog.
- Compare the cluster frequencies with the **Metacluster frequency by sample** bars under the heatmap in **Analysis**, which can also be exported as CSV.
- Use **Layout > All pages, all samples as one PDF** to export a page for each of the 16 samples.

## Where the data come from

- Bodenmiller B, Zunder ER, Finck R, Chen TJ, Savig ES, Bruggner RV, Simonds EF, Bendall SC, Sachs K, Krutzik PO, Nolan GP. Multiplexed mass cytometry profiling of cellular states perturbed by small-molecule regulators. *Nature Biotechnology* 30, 858-867 (2012). <https://doi.org/10.1038/nbt.2317>
- Nowicka M, Krieg C, Crowell HL, Weber LM, Hartmann FJ, Guglietta S, Becher B, Levesque MP, Robinson MD. CyTOF workflow: differential discovery in high-throughput high-dimensional cytometry datasets. *F1000Research* 6:748 (2017). <https://doi.org/10.12688/f1000research.11622.3>

The 16 FCS files are the files that accompany the CyTOF workflow; they were obtained from the authors' download page. `sample_table.csv` was written for this tutorial from the file names.
