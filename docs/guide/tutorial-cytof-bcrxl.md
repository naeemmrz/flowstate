# Tutorial: reproducing a published mass cytometry analysis in FlowState

This tutorial repeats a published analysis of a mass cytometry (CyTOF) experiment, step by step, in FlowState, and then compares what you get with what the authors report. You start from the original FCS files. You look at them, clean them, cluster the cells as the paper does, merge the clusters into the paper's eight cell populations, and test which populations change in abundance and which change their signalling after B-cell receptor stimulation.

- **The paper.** Nowicka M, Krieg C, Crowell HL, Weber LM, Hartmann FJ, Guglietta S, Becher B, Levesque MP, Robinson MD. "CyTOF workflow: differential discovery in high-throughput high-dimensional cytometry datasets." *F1000Research* 6:748 (2017), version 3, doi:10.12688/f1000research.11622.3. It analyses the 16 files used here.
- **The question.** Which cell populations of peripheral blood respond to BCR/FcR cross-linking (BCR-XL), and in which of 14 signalling markers?
- **What you compare at the end.** (1) The populations: do the cell types you name look like theirs? (2) Differential abundance: which populations change in frequency. (3) Differential state: which signalling markers change, in which populations, and in which direction.

Every number and screenshot in the FlowState parts comes from a real run of the app. The published numbers are quoted from the paper's printed tables and read from its Figures 17, 22, 24 and 26; where a number is read from a figure, the text says so. Nothing has been adjusted to make the two agree. Where they do not, both numbers are shown.

You need about two hours and no previous FlowState experience. If you have used FlowJo or Cytobank, the vocabulary will be familiar.

## The data set and the paper's analysis plan

- **Source.** Bodenmiller B. et al., "Multiplexed mass cytometry profiling of cellular states perturbed by small-molecule regulators", *Nature Biotechnology* 30, 858-867 (2012), doi:10.1038/nbt.2317. The files are the ones used in the paper above.
- **Samples.** Peripheral blood mononuclear cells (PBMCs) from 8 healthy donors. Each donor was measured twice: after 30 minutes with a B-cell receptor cross-linker (**BCR-XL**) and left unstimulated (**Reference**). That makes 16 files and 172,791 cells. The files are named `PBMC8_30min_patient<N>_<BCR-XL|Reference>.fcs`. The samples were barcoded, pooled, stained and run together, and then separated again ("debarcoded"), so each file holds one sample.
- **What was measured.** 35 parameters per cell: `Time` and `Cell_length`, 10 lineage markers (CD3, CD45, CD4, CD20, CD33, CD123, CD14, IgM, HLA-DR, CD7), 14 signalling markers (pNFkB, pp38, pStat5, pAkt, pStat1, pSHP2, pZap70, pStat3, pSlp76, pBtk, pPlcg2, pErk, pLat, pS6), 7 barcode channels (BC1 to BC7) and two DNA channels (DNA-1 and DNA-2). The values are raw ion counts.

The paper clusters the 10 lineage markers and then tests the 14 signalling markers. This is how each of its steps maps onto FlowState:

| Paper step | What the paper does | FlowState step |
| --- | --- | --- |
| Transformation | arcsinh with cofactor 5 | The default scale of mass channels (Part 1, step 4) |
| Clustering markers | the 10 lineage markers | Tick the same 10 markers in the FlowSOM form (Part 2) |
| FlowSOM | 10 x 10 grid, metaclustering of the 100 nodes into 20 groups with ConsensusClusterPlus, seed 1234 | FlowSOM with grid 10 x 10, 20 metaclusters, **Consensus metaclustering**, seed 1234 |
| Merging | an expert merges the 20 metaclusters into 8 populations with a merging table (`mergeClusters` in CATALYST): B-cells IgM+, B-cells IgM-, CD4 T-cells, CD8 T-cells, DC, NK cells, monocytes, surface- | **Merging table…** (the same two-column table), then **Make gates from clusters** (Part 2) |
| Differential abundance (DA) | diffcyt-DA-GLMM: a generalized linear mixed model of the cell counts, with patient as a random effect; Benjamini-Hochberg over the 8 populations; 5 % FDR | **Differential analysis**, Measure **Abundance**, Test **Binomial GLMM of the counts**, paired by patient (Part 3) |
| Differential state (DS) | diffcyt-DS-LMM: a linear mixed model of the median of each marker in each population and sample, with patient as a random effect; Benjamini-Hochberg over the 8 x 14 = 112 tests; 5 % FDR | **Differential analysis**, Measure **State**, paired by patient (Part 4) |
| Overall DS | the same test on the medians of all cells of a sample (14 tests) | A second FlowSOM run with one cluster (Part 4) |

The paper's tests are mixed models. FlowState's panel is simpler: for every cluster (and marker) it takes one number per sample (the percentage of cells in the cluster, or the median of the marker in the cluster), pairs the BCR-XL and Reference sample of each patient, and applies a paired t-test (or a Wilcoxon signed-rank test), with Benjamini-Hochberg adjustment over all rows. For abundance, the default is instead a binomial mixed model of the cell counts, as the paper's; for state there is a moderated t-test (limma) as an option. For a balanced paired design such as this one the mixed model with a random intercept per patient and the paired comparison estimate the same difference, but the simple tests' p values are computed differently, so they are not on the same scale (see "How this compares with the paper").

## What you need

- FlowState, in a browser or as the desktop app.
- The 16 FCS files and the sample table. Run `scripts/fetch-demo-data.sh` (they land in `demo/datasets/cytof_bcrxl/`, together with `sample_table.csv`), or download the release asset `flowstate-demo-data.zip`, which contains the same files. The files were obtained from the authors' download page.
- A computer with several cores. On a 16-core computer FlowSOM takes about 7 seconds and UMAP (16,000 cells) about 30 seconds.

> The quick way in. On an empty **Workspace**, **Try with sample data** loads these 16 files into a group called `cytof` with the **Condition** and **Patient** tags already attached (it also loads three conventional flow cytometry files into a group called `conventional_facs`). This tutorial teaches the real route instead, because it is the one you will use with your own files: **Import FCS files…**, then **Sample table…**.

---

## Part 1. Look at the raw files and clean them

### Import the files

1. Open the **Workspace** view. Press **Import FCS files…** (or drop all 16 files on the page) and select the 16 files. They import in a few seconds and the status column of each row shows **ready**. The footer reads "16 samples · 172,791 events". The **Cytometer** column (shown when the window is wide enough, or with the Inspector closed) holds `DVSSCIENCES-CYTOF-5.1.559`, the `$CYT` keyword of the files.

![The workspace after importing the 16 files](img/cytof-bcrxl/01-import.png)

2. Click `PBMC8_30min_patient2_BCR-XL`. The **Inspector** on the right shows the sample: 16,675 events, FCS 3.0, 35 parameters. Scroll to **Parameters**. FlowState has classified the 35 channels: `Time` as **time**, `Cell_length` as **other**, and every metal channel as **mass** (for example "CD3 mass", "pS6 mass"). The number after the dot is the range recorded in the file (`$PnR`). Classifying a channel as mass is what gives it the mass cytometry defaults used below.

![The Parameters list of a CyTOF file](img/cytof-bcrxl/02-inspector-parameters.png)

3. The keywords of the file (instrument `$CYT`, date `20-Feb-2012`, the `$P..` entries of each channel) are further down in the Inspector. There is no `Condition` or `Patient` keyword; the file names are the only record of which sample is which. You add that information in step 8.

### The default scale: arcsinh with cofactor 5

Mass cytometry values are counts with many zeros and a wide range. The paper transforms them with the inverse hyperbolic sine, `arcsinh(x / 5)` ("cofactor 5"), which is linear near zero and logarithmic above about 5 counts. All its clustering and testing is done on this scale.

4. Open **Compensate** and click the **Transforms** tab. There is no compensation to do for mass cytometry (the Compensation tab says "No matrix in this project"). Look at the **In PBMC8_30min_patient2_BCR-XL** column: every marker, barcode and DNA channel is **Arcsinh** with **Cofactor** 5, marked "built-in default". `Time` and `Cell_length` are **Linear**. So there is nothing to set: the default is already the paper's scale. (The **Preset…** menu offers **CyTOF asinh 5** if you ever need to restore it.)

![Default transforms of a CyTOF file](img/cytof-bcrxl/03-transforms-default.png)

### Plot the quality channels

5. Open **Gating** and click `PBMC8_30min_patient2_BCR-XL` in the sample list. Click **1 plot** in the toolbar to get one large plot. A mass cytometry sample opens on its first two marker channels (here CD3 against CD45). Press `X`, type `Time` and press Enter; press `Y`, type `Cell_length` and press Enter. The events are spread evenly along `Time` (about 0 to 2.4 million) with a few short pauses, and `Cell_length` runs from about 10 to 67 with a median of 34. Nothing in the run needs to be cut out.

![Time against Cell_length](img/cytof-bcrxl/04-time-cell-length.png)

6. Set the axes to `DNA-1` and `DNA-2`. The events form one diagonal cloud: cells with a lot of iridium DNA stain in both channels. A sparse tail of events with little DNA runs down to the lower left; these are debris and fragments.

![DNA-1 against DNA-2](img/cytof-bcrxl/05-dna.png)

7. Set the axes to `BC1` and `BC7`. Each sample carries a code in the barcode channels, so every cell of a file sits in one tight cloud at the top right (in this file the medians are 2,517 counts for BC1 and 735 for BC7). After debarcoding the barcode channels carry no further information for this analysis, and the clustering below does not use them.

### Label the samples

The sample table is a CSV or TSV with one row per sample. FlowState matches the rows to the samples by file name and turns every other column into a **tag** column. The one for this data set is `sample_table.csv`:

```
file,Condition,Patient
PBMC8_30min_patient1_BCR-XL.fcs,BCR-XL,P1
PBMC8_30min_patient1_Reference.fcs,Reference,P1
...
```

8. In the **Workspace**, press **Sample table…** and choose `sample_table.csv`. A message says "Added Condition, Patient to 16 samples". The new tag columns, **# CONDITION** (BCR-XL or Reference) and **# PATIENT** (P1 to P8), are scrolled into view; the button "2 more columns →" above the table takes you to the COMPENSATION and STATUS columns after them. Click any sample to see its two tags in the Inspector under **Tags**; you can edit them there.

![The Condition and Patient tags](img/cytof-bcrxl/06-sample-table-tags.png)

9. Above the group list, click the first small icon, **Create group from a keyword rule**. In the dialog "New group from a rule", set **Samples whose** to **Tag Condition**, then tick **One group per value** (the dialog lists the values "BCR-XL, Reference"). The dialog previews the result: "16 samples match in 2 groups · 16 samples will move". Click **Create 2 groups and move 16 samples**. A message says "2 groups created; 16 samples moved".

![The rule dialog with One group per value ticked](img/cytof-bcrxl/07-group-rule.png)

You now have two groups with 8 samples each, **BCR-XL** and **Reference**; the empty **All samples** group stays as it was. Click **All groups** to see all 16 samples. Groups matter in FlowState: gates, tables and charts follow groups, and the Gating sample list shows them as headers. Here the `Patient` tag pairs each BCR-XL sample with its Reference sample in the tests later on.

![The two groups](img/cytof-bcrxl/08-groups.png)

### Check the files with gates

The authors had already pre-gated the cells, so almost everything in a file should be an intact, single, CD45-positive cell. You check this with three gates. The paper does not remove any cells before clustering, and neither will you: these gates are a check, and show how many events a cleaning step would remove (about 3 %). Part 2 clusters all 172,791 events.

A gate belongs to a group. You draw each gate once, on a sample of the BCR-XL group, and then copy it to the other group.

10. Open **Gating**, click `PBMC8_30min_patient2_BCR-XL` and **1 plot**, and set the axes to `DNA-1` (X) and `DNA-2` (Y). Choose the rectangle tool (the second icon in the toolbar, shortcut `R`) and drag a rectangle over the upper right of the cloud. Press Enter to accept the proposed name, then rename the gate: change **Name** in the Inspector to `Intact cells` and press Enter. For exact edges, type them into the **Geometry** boxes: **DNA-1(Ir191)Dd min** `25` and **DNA-2(Ir193)Dd min** `40`, and leave the two max boxes empty ("+∞ (no maximum)"). In this sample the gate holds **16,412 of 16,675 events (98.4 % of parent)**. The **Samples** list at the left now has one header per group (**BCR-XL** and **Reference**, with the number of samples); scroll it, or drag the handle under the list to make it taller or shorter (double-click the handle to reset it).

![The Intact cells gate](img/cytof-bcrxl/09-gate-intact.png)

11. Two cells that stick together give a longer pulse (`Cell_length`) and more DNA than one. Double-click `Intact cells` in the **Populations** tree. The plot now shows that population. Set the axes to `Cell_length` (X) and `DNA-1` (Y) and draw a rectangle. Rename it `Singlets` and set **Cell_length min** `15` and **Cell_length max** `60`. Clear both DNA-1 boxes (select the text and delete it) so that the gate looks at `Cell_length` only. The gate holds **16,223 events, 98.8 % of its parent**.

![The Singlets gate](img/cytof-bcrxl/10-gate-singlets.png)

12. Double-click `Singlets` in the tree, set the axes to `CD45` (X) and `DNA-1` (Y) and draw a rectangle. Rename it `CD45+`, set **CD45(In115)Dd min** to `10` and clear the DNA-1 boxes. The gate holds **16,162 events, 99.6 % of parent** (96.9 % of all events in the file). Nearly every event is CD45-positive, as the pre-gating promised.

![The CD45+ gate](img/cytof-bcrxl/11-gate-cd45.png)

13. Right-click `Intact cells` in the tree and choose **Apply to all groups**. A message says "Applied to 1 group · Ctrl+Z to undo". The gate and its two children now exist in the Reference group too. Click `PBMC8_30min_patient2_Reference` to see: 16,398 intact cells (98.0 %), 16,202 singlets and 16,150 `CD45+` events.

![The gate context menu with Apply to all groups](img/cytof-bcrxl/12-apply-all-groups.png)

Events that survive the three gates, in all 16 samples (**Tables** > **Counts and % parent** gives these numbers):

| Population | Events | % of all events |
| --- | --- | --- |
| All events | 172,791 | 100 |
| Intact cells | 169,779 | 98.26 |
| Singlets | 167,704 | 97.06 |
| CD45+ | 167,124 | 96.72 |

Per sample, between 95.5 % and 98.6 % of the events survive. Only about 3 % of the events would be removed, which is what you expect from pre-gated files.

14. Double-click `CD45+` in the tree of `PBMC8_30min_patient2_BCR-XL` and look at two pairs of lineage markers. `CD3` against `CD20`: T cells are CD3-high and CD20-negative; a smaller group of B cells is CD20-high and CD3-negative. `CD33` against `CD14`: most cells are negative for both; a minority of myeloid cells is CD33-positive, and some are also CD14-positive.

![CD3 against CD20](img/cytof-bcrxl/13-biaxial-cd3-cd20.png)

![CD33 against CD14](img/cytof-bcrxl/14-biaxial-cd33-cd14.png)

Gating every population by hand with 10 lineage markers would take a long time. The paper finds the populations by clustering, and so do you.

---

## Part 2. Cluster as the paper does

### FlowSOM on the 10 lineage markers

15. Open **Analysis** ("Advanced analysis") and click the **FlowSOM** card. The form has three columns: **Samples and populations**, **Parameters** and **Settings**.
16. **Samples and populations.** Leave **Population for all samples** on `All events`. Both groups, **BCR-XL** and **Reference**, are ticked already (8/8 each), so all 16 samples are used. (The paper clusters all cells of all samples together, and so do you. Choosing `/Intact cells/Singlets/CD45+` instead would leave out the 3.3 % of events that the gates remove.)
17. **Parameters.** Press **None** (under the list), then tick the 10 lineage markers: CD3, CD45, CD4, CD20, CD33, CD123, CD14, IgM, HLA-DR and CD7. Do not tick signalling markers, barcodes or DNA channels. Each ticked marker's scale menu already reads **Workspace (asinh(x/5))**, the arcsinh cofactor 5 of Part 1; leave it.

![The parameters of the FlowSOM form](img/cytof-bcrxl/15-flowsom-parameters.png)

18. **Settings.** Set **Seed** to `1234`, **Grid width** to `10`, **Grid height** to `10` and **Metaclusters** to `20`, and tick **Consensus metaclustering** ("Resampling-based consensus (ConsensusClusterPlus style)"). Leave **Events per sample** at 200000 (all events are used) and **Passes** at 10.

![The settings of the FlowSOM form](img/cytof-bcrxl/16-flowsom-settings.png)

19. Press **Run**. It finishes in about **7 s** (7.4 s in the run list) and uses **172,791 events** from 16 samples. The results appear below the run list: a square plot coloured by cluster (the handle under the plot resizes it), the sections **Gates from clusters** and **Merge metaclusters**, the **Cluster sizes**, the **FlowSOM tree**, **Cluster phenotypes** (a heatmap) and, further down, **Differential analysis**.

![FlowSOM results](img/cytof-bcrxl/17-flowsom-results.png)

| Setting | Value | Paper |
| --- | --- | --- |
| Population | All events, all 16 samples | all cells |
| Parameters | CD3, CD45, CD4, CD20, CD33, CD123, CD14, IgM, HLA-DR, CD7 (arcsinh, cofactor 5) | the same 10 lineage markers |
| Events | 172,791 (all) | 172,791 |
| Grid, metaclusters | 10 x 10, 20 (consensus) | 10 x 10, 20 (ConsensusClusterPlus, maxK = 20) |
| Seed | 1234 | 1234 |
| Time | 7.4 s (16-core compute node) | |

The seed is the same, but FlowState and the paper's R packages are different implementations, so the same seed does not give the same clusters. You get 20 metaclusters of your own, and you merge them yourself, as the paper's "expert" did.

### Read the clusters with the heatmap

20. Scroll to **Cluster phenotypes**. Click **Min-max** and tick **Values**. Each row is a metacluster (its id and its share of the events at the left); each column is a marker; the number is the median of that marker in the cluster, scaled from 0 (the lowest cluster) to 1 (the highest cluster). **Order by similarity** keeps similar rows together. This is the counterpart of the paper's heatmap of the 20 metaclusters (its Figure 6).

![Heatmap of the 20 metaclusters](img/cytof-bcrxl/18-heatmap-20.png)

Pointing at a cell shows the median in arcsinh units. The table below lists those medians, with my reading of each cluster and the paper population I assigned it to. A median of about 1 is about 6 ion counts and a median of 3.5 about 80 counts.

| Metacluster | Share | CD3 | CD4 | CD7 | CD20 | IgM | CD33 | CD14 | HLA-DR | CD123 | CD45 | Reading | Population |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 3.4 % | -0.1 | 0.0 | 0.0 | 4.1 | 3.2 | 0.4 | 0.0 | 3.0 | 0.0 | 5.1 | CD20+ IgM+ HLA-DR+ | B-cells IgM+ |
| 2 | 2.3 % | 0.3 | 0.0 | 0.0 | 3.7 | 0.6 | 0.2 | 0.0 | 2.6 | -0.1 | 5.1 | CD20+ HLA-DR+, IgM low | B-cells IgM- |
| 3 | 3.7 % | 1.6 | 2.1 | -0.1 | 0.6 | -0.1 | 1.4 | 0.9 | 3.1 | 0.2 | 5.4 | CD33+ CD14+ HLA-DR+, some CD4 | monocytes |
| 4 | 1.4 % | 1.9 | 1.3 | 0.3 | 0.0 | 0.0 | 2.5 | 2.0 | 3.4 | 2.4 | 5.5 | CD33, CD14, HLA-DR and CD45 highest | monocytes |
| 5 | 1.2 % | 0.6 | 0.1 | 0.1 | 0.0 | -0.1 | 0.0 | 0.5 | 1.1 | 4.3 | 3.7 | CD123 highest, HLA-DR moderate, CD45 lower | DC |
| 6 | 3.5 % | 0.0 | 0.2 | 0.4 | -0.1 | -0.1 | 0.3 | 0.6 | 2.8 | 0.4 | 5.1 | HLA-DR+, CD14 and CD33 low | monocytes |
| 7 | 3.7 % | 1.8 | 0.1 | 0.0 | 0.0 | -0.1 | 0.9 | 0.9 | 1.7 | 0.0 | 5.4 | CD33, CD14, HLA-DR moderate, CD3 low | monocytes |
| 8 | 2.2 % | 1.1 | 0.3 | 0.0 | 0.0 | -0.1 | 0.1 | 0.2 | 0.7 | 2.2 | 5.4 | CD3 low, CD123 moderate, nothing else (uncertain) | CD8 T-cells |
| 9 | 1.0 % | 3.1 | -0.1 | 3.5 | -0.1 | 0.0 | -0.1 | 0.0 | 0.4 | 2.3 | 5.3 | CD3+ CD4- CD7+ | CD8 T-cells |
| 10 | 2.4 % | -0.2 | 0.0 | 0.0 | 0.0 | -0.1 | -0.1 | 0.0 | 0.0 | -0.1 | 2.2 | everything negative, CD45 lowest | surface- |
| 11 | 3.3 % | 1.9 | 2.0 | 0.0 | 1.4 | -0.1 | 0.1 | 0.0 | 0.0 | -0.1 | 5.3 | CD3+ CD4+, some CD20 signal | CD4 T-cells |
| 12 | 2.1 % | 3.5 | 3.6 | 2.9 | 0.0 | -0.1 | -0.1 | 0.0 | 0.2 | 2.2 | 5.3 | CD3+ CD4+ CD7+ | CD4 T-cells |
| 13 | 6.3 % | 1.0 | -0.1 | 0.2 | -0.1 | -0.1 | -0.1 | 0.0 | 0.0 | -0.1 | 5.2 | CD3 low, CD4- CD7- (uncertain) | CD8 T-cells |
| 14 | 11.9 % | 3.4 | 3.4 | 1.0 | 0.0 | -0.1 | -0.1 | 0.0 | -0.1 | -0.1 | 5.4 | CD3+ CD4+ | CD4 T-cells |
| 15 | 6.2 % | 3.3 | -0.1 | 1.7 | -0.1 | -0.1 | -0.1 | 0.0 | 0.0 | -0.1 | 5.5 | CD3+ CD4- CD7 mid | CD8 T-cells |
| 16 | 10.2 % | -0.2 | -0.1 | 4.0 | 0.0 | -0.1 | -0.1 | 0.1 | 0.2 | -0.1 | 5.0 | CD3- CD7+ | NK cells |
| 17 | 16.1 % | 2.7 | 0.0 | 3.7 | 0.0 | -0.1 | -0.1 | 0.0 | 0.1 | -0.1 | 5.2 | CD3+ CD4- CD7+ | CD8 T-cells |
| 18 | 17.9 % | 3.5 | 3.7 | 3.4 | 0.0 | -0.1 | -0.1 | 0.0 | 0.1 | -0.1 | 5.3 | CD3+ CD4+ CD7+ | CD4 T-cells |
| 19 | 0.6 % | 0.2 | 2.6 | 2.7 | 0.1 | -0.1 | -0.1 | -0.1 | 0.0 | -0.1 | 4.5 | CD3 low, CD4+ CD7+, CD45 lower | CD4 T-cells |
| 20 | 0.4 % | 2.5 | 0.3 | 4.1 | 2.2 | 0.0 | 0.2 | 0.3 | 2.0 | -0.1 | 5.4 | CD3+ CD7+ with some CD20 and HLA-DR (uncertain) | CD8 T-cells |

Merging by eye is a judgement, as the paper says of its own merging ("somewhat manual, based partially on visual inspection of UMAP plots and heatmaps"). Three things to know about mine. CD8 was not measured, so "CD8 T-cells" means CD3+ CD4- T cells. Metaclusters 8 and 13 (together 8.5 % of the cells) are the least certain calls: CD3 is low (about 5 counts), CD4 and CD7 are negative and no myeloid marker is on, so they could be dim T cells or something else; I put them with the CD8 T cells. Metaclusters 1 and 2 are both B cells and differ mainly in IgM, which is how the paper splits "B-cells IgM+" and "B-cells IgM-". Your own metaclusters may differ in number and order from mine if your build differs; read the heatmap rather than the ids.

### Merge the metaclusters into the paper's eight populations

21. Scroll to **Merge metaclusters**. The paper (with CATALYST) merges with a *merging table*: a two-column table that gives each metacluster its population. FlowState takes the same table. Press **Merging table…** and paste this one into the box (or press **Load file…** and choose a CSV or TSV file with the same two columns; a header row is optional):

```
cluster,population
1,B-cells IgM+
2,B-cells IgM-
3,monocytes
4,monocytes
5,DC
6,monocytes
7,monocytes
8,CD8 T-cells
9,CD8 T-cells
10,surface-
11,CD4 T-cells
12,CD4 T-cells
13,CD8 T-cells
14,CD4 T-cells
15,CD8 T-cells
16,NK cells
17,CD8 T-cells
18,CD4 T-cells
19,CD4 T-cells
20,CD8 T-cells
```

Press **Apply table**. The run is computed again with every merge in one go ("the run is computed again with the merge…" shows while it works, a few seconds), and the note under the box reads "3 merges made; 0 cluster gates renamed. 8 populations have no cluster gate yet: Make gates from clusters, then apply the table again to name them." (You make the gates in step 23.) The note at the bottom of the section reads "Merged so far: 3+4+6+7, 8+9+13+15+17+20, 11+12+14+18+19." A merged cluster keeps the lowest id, so the eight populations have the ids 1, 2, 3, 5, 8, 10, 11 and 16; until they are named, merged clusters are labelled with their parts ("MC3+4+6+7"). One undo restores the split. **Export merging table** saves the current merges and names in the same format (`FlowSOM 1_merging_table.csv`, with CATALYST's header `original_cluster,new_cluster`).

You can also merge by hand: tick **3**, **4**, **6** and **7** and press **Merge metaclusters 3, 4, 6, 7**, and so on for each population. Each merge computes the run again.

![The Merge metaclusters section with the merging table](img/cytof-bcrxl/19-merge-select.png)

| Population | Metaclusters merged | Id | Events | Share of all events |
| --- | --- | --- | --- | --- |
| B-cells IgM+ | 1 | 1 | 5,881 | 3.4 % |
| B-cells IgM- | 2 | 2 | 4,005 | 2.3 % |
| monocytes | 3, 4, 6, 7 | 3 | 21,390 | 12.4 % |
| DC | 5 | 5 | 1,993 | 1.2 % |
| CD8 T-cells | 8, 9, 13, 15, 17, 20 | 8 | 55,796 | 32.3 % |
| surface- | 10 | 10 | 4,110 | 2.4 % |
| CD4 T-cells | 11, 12, 14, 18, 19 | 11 | 62,004 | 35.9 % |
| NK cells | 16 | 16 | 17,612 | 10.2 % |

22. Look at the heatmap again (if you have not yet, press **Min-max** and tick **Values**; the settings are kept through merges and reloads). It now has 8 rows and is the counterpart of the paper's Figure 17, the heatmap of its 8 populations. Compare it with the paper's: B-cells IgM+ are CD20, IgM and HLA-DR high; the DC row has the highest CD123 (1.00 here) with a lower CD45 and moderate HLA-DR; NK cells are CD7-high and CD3-low; the CD4 T cells are CD3, CD4 and CD7 high; the monocytes have CD33, CD14 and HLA-DR high; "surface-" is negative for everything with the lowest CD45. The patterns agree with the paper's Figure 17 (compared by eye).

![Heatmap of the 8 merged populations](img/cytof-bcrxl/20-heatmap-merged.png)

### Turn the clusters into named populations

23. In **Gates from clusters** leave **Inside** on `All events` and press **Make gates from clusters**. FlowState reports "16 gates added." (8 clusters in each of the 2 groups: the gates are made in every group of the run, and a message says "16 cluster gates created in groups BCR-XL, Reference"). They show up as populations in **Gating**, can be used in tables, and can be chosen as the population of any analysis. Now press **Apply table** again (the merging table is still in its box): no merge is needed this time, and the note reads "No merge needed; 16 cluster gates renamed." Every cluster gate, in both groups, now has the name of its population.

![Gates from clusters](img/cytof-bcrxl/21-gates-from-clusters.png)

24. Open **Gating**, click `PBMC8_30min_patient2_BCR-XL` and look under `All events`: the eight cluster gates are named `B-cells IgM+`, `B-cells IgM-`, `monocytes`, `DC`, `CD8 T-cells`, `surface-`, `CD4 T-cells` and `NK cells`. Click `PBMC8_30min_patient2_Reference`: its tree has the same eight names (and the three gates of Part 1).

Without a merging table, the gates get automatic names built from the markers that are high ("MC1 IgM+ CD20+ HLA-DR+ CD7- CD3-", "MC16 CD7+ CD3-", or "Metacluster 8" when nothing stands out). You can rename them by hand: click a gate in the tree of one group and change **Name** in the Inspector; then click any of the eight cluster gates, press Ctrl+A (the Inspector says "8 gates selected"), open **More** above the plot and choose **Apply selected gates to all groups**. The gates are matched by cluster, not by name, so the other group's cluster gates are renamed to match instead of being duplicated.

![Eight cluster gates selected, with Apply selected gates to all groups in the More menu](img/cytof-bcrxl/22-apply-all-groups.png)

Because the names are now identical in both groups, every table, chart and layout lists each population once: the **Population** menu of **Tables** and the **Populations** list of **Layout** show `B-cells IgM+`, `B-cells IgM-`, `monocytes`, `DC`, `CD8 T-cells`, `surface-`, `CD4 T-cells` and `NK cells` once each, and a column made for `B-cells IgM+` has a value for all 16 samples. The differential tables of Part 3 and Part 4 also use these names, so name the gates before you open them. In `PBMC8_30min_patient2_BCR-XL` (16,675 events) the tree reads: B-cells IgM+ 192 (1.15 %), B-cells IgM- 218 (1.31 %), monocytes 1,335 (8.01 %), DC 145 (0.87 %), CD8 T-cells 7,514 (45.1 %), surface- 335 (2.01 %), CD4 T-cells 5,625 (33.7 %), NK cells 1,311 (7.86 %). Percentages in the tree are of the parent, `All events`. In the Reference sample of the same donor (16,725 events) the B cells are 426 (2.55 %) and 280 (1.67 %), the CD4 T cells 7,991 (47.8 %), the CD8 T cells 4,462 (26.7 %) and the NK cells 1,036 (6.19 %): the first hint of what Part 3 tests.

![The renamed populations in the Gating tree](img/cytof-bcrxl/23-gating-tree-named.png)

### How the populations compare with the paper's

The paper's topTable prints the percentage of each population in each of the 16 samples. The mean of those 16 percentages, next to the mean of the 16 percentages in FlowState (the paper's values are printed to one decimal, so they are rounded):

| Population | FlowState events | FlowState (mean of 16 sample %) | Paper (mean of 16 sample %) |
| --- | --- | --- | --- |
| B-cells IgM+ | 5,881 | 3.6 % | 4.1 % |
| B-cells IgM- | 4,005 | 2.3 % | 1.8 % |
| CD4 T-cells | 62,004 | 35.8 % | 36.4 % |
| CD8 T-cells | 55,796 | 32.0 % | 29.1 % |
| DC | 1,993 | 1.1 % | 1.1 % |
| NK cells | 17,612 | 10.1 % | 14.0 % |
| monocytes | 21,390 | 12.7 % | 11.2 % |
| surface- | 4,110 | 2.4 % | 2.2 % |

Six of the eight agree within 1.5 percentage points. CD8 T cells (32.0 % against 29.1 %) and NK cells (10.1 % against 14.0 %) do not. The clusters cannot be matched one-to-one, so I cannot say why. One candidate: I put the uncertain CD3-low metaclusters 8 and 13 (8.5 % of the cells) with the CD8 T cells, and if some of them are NK cells in the paper's merging, both numbers move towards the paper's. I have not tested that.

---

## Part 3. Differential abundance

The paper asks first whether the proportion of any population changes after BCR-XL. It finds that it does, for 6 of the 8 populations (its Figure 22).

25. Scroll down the results of the run to **Metacluster frequency by sample**. Each bar is a sample, split by population in the colours of the plot above. The labels leave out the part all sample names share ("patient1_BCR-XL" for `PBMC8_30min_patient1_BCR-XL`); tick **Table** to see the numbers. This is the counterpart of the paper's Figure 20. The BCR-XL samples (top eight bars) have thinner B-cell slices (orange and light blue) and thicker CD8 (grey) and NK (cyan) slices than the Reference samples (bottom eight).

![Frequency of the populations in each sample](img/cytof-bcrxl/24-frequency-bars.png)

26. Scroll to **Differential analysis**. The form has already filled itself in from the tags: **Measure** `Abundance: % of cells in the cluster`, **Compare by** `Tag Condition`, **Baseline** `Reference` against `BCR-XL`, **Paired by** `Tag Patient`, **Test** `Binomial GLMM of the counts (as diffcyt)` (the default for abundance when each level has at least 3 samples, otherwise a t test with a note; the other choices are `Paired t-test` and `Wilcoxon signed-rank`). The text under the form says "BCR-XL against Reference, paired by tag patient. Percent of each sample's events that were given a cluster; log2 FC is the log2 ratio of the two means, with 0.01 percentage points added to both so an empty cluster stays finite. p values are from a binomial mixed model of the cell counts, logit(p) ~ level + (1 | tag patient) + (1 | sample), Wald test of the level (Laplace approximation, as lme4 and diffcyt-DA-GLMM); the table shows the percentages. p values are adjusted over all 8 rows (Benjamini-Hochberg). Rank tests are exact when there are no ties and use a normal approximation with tie correction otherwise, so they can differ slightly from other software." The table has one row per population, labelled with the name of its cluster gate, and starts sorted by adjusted p. Click a column heading to sort by it, and click it again to reverse the order (the heading shows ▲ or ▼). The **n** column is the number of pairs; click a row to select that cluster in the plot above; **Export CSV** saves the whole table, in a file whose name says what it holds: `FlowSOM_1_DA_BCR-XL_vs_Reference_paired_by_Tag_Patient_glmm.csv` (the last word is `ttest`, `rank`, `glmm` or `limma` after the test; DA is the abundance table; the state table of Part 4 is `FlowSOM_1_DS_…`). The CSV starts with the same columns as the table (cluster, means, difference, n, test, p, adjusted p) and then adds `cluster_id`, the medians of each level, `log2_fold_change`, `model_log_odds_ratio` (GLMM), a `note` and one `value_<sample>` column (and, for abundance, one `count_<sample>` column) per sample, so the whole table can be recomputed elsewhere. **Paired by** lists only the keys that pair the two levels (at least 2 values present in both); the settings of the panel are saved with the project, one set per run.

![Differential abundance](img/cytof-bcrxl/25-differential-abundance.png)

The rows carry the gate names of step 24. (Before the gates are named, the rows show the automatic gate names such as "MC16 CD7+ CD3-"; a run that has no gates shows `Metacluster 16` and so on.) The **Id** column below is the merged metacluster id of step 21. Result, with the paper's values next to them:

| Population | Id | Reference (mean %) | BCR-XL (mean %) | Direction | FlowState adj. p | Significant | Paper: Reference / BCR-XL | Paper adj. p | Significant |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| NK cells | 16 | 9.0 | 11.2 | up | <1e-10 (7.7e-55 in the CSV) | yes | 13.0 / 15.0 | 3.6e-12 | yes |
| B-cells IgM+ | 1 | 4.5 | 2.8 | down | 9.1e-9 | yes | 4.9 / 3.3 | 9.2e-8 | yes |
| DC | 5 | 0.9 | 1.3 | up | 4.8e-8 | yes | 1.0 / 1.2 | 1.4e-4 | yes |
| CD8 T-cells | 8 | 27.1 | 36.9 | up | 6.5e-6 | yes | 25.0 / 33.3 | 0.0019 | yes |
| B-cells IgM- | 2 | 2.5 | 2.0 | down | 1.1e-5 | yes | 2.2 / 1.5 | 8.8e-11 | yes |
| CD4 T-cells | 11 | 39.7 | 31.9 | down | 1.4e-5 | yes | 39.6 / 33.2 | 0.0025 | yes |
| monocytes | 3 | 13.7 | 11.6 | down | 0.11 | no | 12.1 / 10.4 | 0.26 | no |
| surface- | 10 | 2.5 | 2.2 | down | 0.20 | no | 2.4 / 2.1 | 0.26 | no |

(The FlowState p values are the Wald tests of the binomial GLMM; the NK cells' is far below the paper's (the app shows p values below 1e-10 as `<1e-10`; the CSV keeps the exact value, 7.7e-55) because for that population the model estimates the sample-to-sample extra variation as zero (a singular fit, as in R), so it treats the cell counts as exactly binomial and very precise. I checked the GLMM fits against R's `lme4::glmer` (the same model, Laplace approximation) on these counts: estimates agree to 2 decimals, the standard errors (the Hessian-based ones of `summary(glmer)`) within 3 % and the p values within 0.1 in log10 on these counts (within 0.02 on an unbalanced design of 6 against 4 samples); the reference script is `demo/beta/fix10/da10_reference.R`. The paper's adjusted p values are those of its patient-paired GLMM, `da_res2`; the paper's means are the means of the proportions in its printed topTable. The paper does not state directions in words; they are read from those proportions.)

27. Compare the two results.

- **The same six populations are significant and the same two are not.** Both analyses find NK cells, B-cells IgM-, B-cells IgM+, DC, CD8 T-cells and CD4 T-cells changed at 5 % FDR, and neither finds a change in monocytes or surface- cells.
- **The directions agree.** B cells and CD4 T cells fall; NK cells, DC and CD8 T cells rise.
- **The sizes of the changes agree roughly.** Examples: B-cells IgM+ 4.5 to 2.8 % in FlowState against 4.9 to 3.3 % in the paper; CD8 T cells 27.1 to 36.9 % against 25.0 to 33.3 %.
- **The p values are on the scale of the paper's.** The same model gives p values from 1e-5 to 1e-55 for the six populations; they are not equal to the paper's, because the clusters and the counts differ, but they are no longer the 1e-3 of a paired t-test on eight percentages. Choose `Paired t-test` or `Wilcoxon signed-rank` to see the simple tests: the paired t-test gives adjusted p 9.2e-4 for NK cells, and the same six populations are significant.
- **Pairing matters in both.** In the paper, a model without the patient term finds 3 of the 8 populations and the patient-paired model finds 6. In FlowState, switch **Paired by** to `Not paired` with the GLMM (the patient effect drops out of the model) and 3 populations are significant: B-cells IgM+ (adjusted p 0.019), CD8 T-cells (0.020) and CD4 T-cells (0.019), also 3 of 8 as in the paper. With the simple tests the unpaired comparison finds none (Welch t-test: smallest adjusted p 0.072; Mann-Whitney 0.083). With **Wilcoxon signed-rank** and pairing, the same 6 populations are significant (adjusted p 0.016 to 0.021), because with 8 pairs the exact test cannot go below p = 0.0078.

Percentages of cells add up to 100 %, so a fall in one population pushes the others up. A drop in B cells and a rise in T cells can be one effect seen twice; the abundance test does not say which population "really" changed.

---

## Part 4. Differential state

The paper's main question is which signalling markers change, in which populations. For each of the 8 populations and the 14 signalling markers it takes the median of the marker in each sample (on the arcsinh scale) and tests BCR-XL against Reference with patient as a random effect: 8 x 14 = 112 tests, adjusted with Benjamini-Hochberg at 5 % FDR. It reports 84 of 112 significant, against 44 of 112 when the patient is left out of the model.

28. In **Differential analysis** set **Measure** to `State: median of a marker in the cluster`. Under the form, **Markers (14 of 24)** lists the markers tested; by default these are the markers the clustering did not use, so they are the 14 signalling markers, the same 14 as the paper. The text under the form says "BCR-XL against Reference, paired by tag patient. Medians on the displayed scale (arcsinh for mass cytometry); a sample needs at least 10 events in the cluster. Columns show the mean of the samples; Difference is compared level minus baseline. p values are adjusted over all 112 rows (Benjamini-Hochberg)." The first computation takes a moment, because it reads the cluster of every cell. Leave the other settings as they are.

![Differential state](img/cytof-bcrxl/26-differential-state.png)

The columns are **Reference (median)** and **BCR-XL (median)** (the mean over the patients of the median), **Difference** (BCR-XL minus Reference, in arcsinh units), **n** (pairs with at least 10 events in the cluster), **p** and **Adj. p**; every heading sorts the table when you click it. The rows carry the cluster gate names. The first rows are the B cells' pS6: B-cells IgM- 0.46 to 3.69, adjusted p 6.1e-6, and B-cells IgM+ 1.51 to 3.91, adjusted p 2.0e-5. If any row rested on fewer than 3 complete pairs, a note above the table would say so ("their p values are not reliable. Check what the samples are paired by"); here none does, the smallest number of pairs is 7.

29. **73 of the 112 rows are significant at 5 % FDR.** The table below gives the Difference for every marker and population; bold means adjusted p below 0.05. Significance is not size: the pSHP2 differences (about 0.01 arcsinh units) and pZap70 in T cells (0.03) are consistent across the patients but a fraction of a count, while pS6 in B cells changes by 2.4 to 3.2 units.

| Marker | B-cells IgM+ | B-cells IgM- | CD4 T-cells | CD8 T-cells | NK cells | monocytes | DC | surface- |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| pS6 | **+2.41** | **+3.23** | **+0.16** | **+0.18** | **+0.18** | **+1.33** | +0.25 | **+0.06** |
| pPlcg2 | **+1.72** | **+1.50** | +0.29 | +0.14 | **+0.46** | +0.18 | +0.31 | −0.04 |
| pErk | **+1.27** | **+1.06** | **+0.33** | +0.22 | **+0.36** | **+0.45** | **+0.28** | +0.15 |
| pAkt | **+0.67** | **+0.67** | **+0.62** | **+0.39** | **+0.40** | **+0.51** | +0.07 | +0.12 |
| pZap70 | **+0.39** | **+0.18** | **+0.03** | **+0.03** | **+0.11** | +0.05 | +0.07 | +0.04 |
| pSHP2 | **+0.01** | **+0.01** | **+0.01** | **+0.01** | **+0.01** | +0.03 | **+0.02** | −0.00 |
| pLat | +0.15 | +0.12 | **+0.40** | **+0.17** | **+0.23** | **+0.18** | **+0.18** | +0.08 |
| pStat1 | +0.14 | −0.01 | **+0.44** | +0.09 | +0.12 | **−0.34** | −0.06 | −0.00 |
| pStat3 | +0.09 | +0.04 | **+0.10** | +0.10 | +0.11 | +0.12 | **+0.20** | +0.09 |
| pStat5 | +0.02 | −0.00 | +0.00 | −0.01 | −0.02 | −0.02 | +0.04 | **−0.01** |
| pNFkB | **−0.57** | **−0.98** | **−1.02** | **−1.16** | **−0.94** | **−1.08** | **−0.86** | **−0.87** |
| pBtk | **−0.36** | **−0.52** | **−0.40** | **−0.40** | **−0.55** | **−0.48** | **−0.33** | **−0.57** |
| pSlp76 | +0.06 | **−0.17** | **−0.31** | **−0.34** | **−0.44** | **−0.52** | **−0.28** | **−0.43** |
| pp38 | **−0.45** | **−0.74** | **−0.84** | **−0.56** | **−0.48** | −0.66 | **−0.58** | **−0.34** |

Read it by rows and by columns. **B cells** (both) change most: pS6, pPlcg2 and pErk up by 1 to 3 units, pAkt up by 0.7, pZap70 up. **Monocytes** show the second largest response: pS6 up 1.3, pErk and pAkt up by about 0.5. **T cells, NK cells and DC** show small rises in pS6, pErk, pAkt and pLat. **pNFkB and pBtk fall in all eight populations**, pSlp76 and pp38 in almost all. pStat1, pStat3 and pStat5 hardly change.

30. **Check it against the paper.** The paper's Figure 24 lists the top 50 cluster-marker combinations by adjusted p; its first 13 have an adjusted p printed as 0.0e+00. I read all 50 from the figure (names and adjusted p) and looked each one up in the FlowState table:

- **48 of the 50 are significant in FlowState** (adjusted p below 0.05, same direction). The two that are not: pStat3 in B-cells IgM- (paper 2.7e-3, FlowState 0.10) and pZap70 in surface- cells (paper 2.9e-3, FlowState 0.073). I could read the direction of 48 of the 50 rows from the figure's colours, and all 48 agree with the FlowState differences.
- The paper's 13 strongest rows are in FlowState: pNFkB in surface- cells (FlowState adjusted p 2.5e-4); pAkt in B-cells IgM- (1.2e-4); pZap70 in B-cells IgM+ (1.2e-3) and in CD4 T cells (6.0e-5); pBtk in CD4 T cells (1.2e-4), NK cells (7.4e-5), monocytes (5.4e-4) and surface- cells (2.0e-4); pPlcg2 in B-cells IgM+ (1.2e-4); pErk in B-cells IgM+ (2.5e-4); pS6 in B-cells IgM+ (2.0e-5), B-cells IgM- (6.1e-6) and monocytes (2.7e-4). They rank 1 to 16 among FlowState's 112 rows.

The paper also prints, for B-cells IgM+, the first five markers of the panel (a table of p values and the median in each sample). The paper's medians are almost the same as FlowState's:

| Marker | Paper: Reference / BCR-XL median | Paper adj. p | FlowState: Reference / BCR-XL | FlowState adj. p | Same call at 5 % |
| --- | --- | --- | --- | --- | --- |
| pNFkB | 1.94 / 1.31 | 3.4e-10 | 1.93 / 1.36 | 0.0023 | yes |
| pp38 | 0.51 / 0.05 | 0.0036 | 0.49 / 0.05 | 0.034 | yes |
| pStat5 | -0.05 / -0.03 | 0.046 | -0.05 / -0.03 | 0.13 | no (paper significant, FlowState not) |
| pAkt | 2.31 / 2.99 | 4.6e-13 | 2.30 / 2.98 | 0.0021 | yes |
| pStat1 | 0.09 / 0.25 | 0.089 | 0.08 / 0.21 | 0.15 | yes |

31. **Count, with and without pairing.** The paper: 84 of 112 with the patient in the model, 44 of 112 without. FlowState: 73 of 112 with **Paired by** `Tag Patient` and **Test** `Paired t-test`; 75 with `Wilcoxon signed-rank`; 39 with **Paired by** `Not paired` (Welch t-test). **Test** also offers `Moderated t (limma)`, which shrinks the variance of each row towards a value estimated from all 112 rows, as diffcyt-DS-limma does (with the patient as a fixed term; I checked the implementation against R's `limma` on a test matrix, I did not run it on this table). Switch the two menus and read the sentence under the form ("p values are adjusted over all 112 rows") to see the count change. FlowState finds fewer than the paper in both settings, and the ratio between paired and unpaired is similar (73 to 39 against 84 to 44).

### Overall change in each marker

The paper also tests each marker on all cells of a sample, without clusters (its Figure 26): 14 tests, 12 significant. You can get the same table from the panel with a run that has one cluster.

32. In **Analysis**, click the **FlowSOM** card again. Tick the same 10 lineage markers, set **Name** to `All cells`, **Grid width** and **Grid height** to `4` and **Metaclusters** to `2` (the form does not accept 1). A second run of the same kind starts with the previous run's **Seed** (1234) and **Consensus metaclustering** setting; leave them. Press **Run** (1.4 s to 1.6 s in the run list). In its results, tick **Metacluster 1** and **Metacluster 2**, press **Merge metaclusters 1, 2**, and open **Differential analysis** with **Measure** `State`. There is one cluster holding all 172,791 cells, and the table has 14 rows, labelled `Metacluster 1` because this run has no cluster gates: "p values are adjusted over all 14 rows (Benjamini-Hochberg)."

![Differential state of all cells](img/cytof-bcrxl/27-differential-overall.png)

The paper's adjusted p values are read from its Figure 26. Its directions (read from the heatmap colours) are lower in BCR-XL for pBtk, pSlp76 and pNFkB and higher for pAkt, pS6 and pZap70; FlowState has the same directions.

| Marker | Paper adj. p | FlowState: Reference / BCR-XL | FlowState adj. p | Significant in both |
| --- | --- | --- | --- | --- |
| pBtk | printed as 0 | 0.42 / -0.04 | 1.9e-4 | yes |
| pSlp76 | 1.6e-8 | 0.31 / -0.06 | 0.0026 | yes |
| pNFkB | 6.2e-8 | 2.30 / 1.22 | 0.0026 | yes |
| pAkt | 1.2e-6 | 2.12 / 2.62 | 0.0064 | yes |
| pS6 | 3.9e-6 | -0.01 / 0.27 | 0.0064 | yes |
| pZap70 | 7.2e-5 | -0.04 / 0.00 | 0.0088 | yes |
| pSHP2 | 0.0012 | -0.07 / -0.06 | 0.021 | yes |
| pp38 | 0.0041 | 0.71 / -0.04 | 0.022 | yes |
| pLat | 0.0044 | 0.17 / 0.40 | 0.022 | yes |
| pStat3 | 0.0079 | 0.11 / 0.21 | 0.047 | yes |
| pErk | 0.011 | 0.17 / 0.48 | 0.044 | yes |
| pPlcg2 | 0.048 | 0.50 / 0.79 | 0.10 | no (paper significant, FlowState not) |
| pStat1 | 0.20 | 0.99 / 1.16 | 0.25 | no, in both |
| pStat5 | 0.35 | -0.03 / -0.05 | 0.34 | no, in both |

11 of the 14 markers are significant in FlowState, 12 in the paper. The same two markers (pStat1, pStat5) are not significant in either, and their adjusted p values (0.25 and 0.34 here, 0.20 and 0.35 in the paper) are close. The five strongest in the paper (pBtk, pSlp76, pNFkB, pAkt, pS6) are the five strongest here, with pS6 and pAkt in the other order.

---

## Part 5. One figure, and save the project

The paper shows the UMAP of the lineage markers and the pS6 signal; you finish with a figure that has the UMAP and the paired pS6 chart.

### UMAP on the same markers

33. In **Analysis**, click the **UMAP** card. Set the form up like the FlowSOM one: **Population for all samples** `All events`, press **None**, tick the same 10 lineage markers. Under **Settings** set **Events in total** to `16000`, which the form describes as "Split across the 16 samples: up to 1,000 each" (the paper's UMAP uses 1,000 cells per sample), and **Seed** to `1234`. Leave **Neighbours**, **Min distance** and **Epochs** as they are.

![The UMAP settings](img/cytof-bcrxl/28-umap-settings.png)

34. Press **Run**. It takes about **30 s** (28.1 s in the run list here) and embeds **16,000 events**. The plot is square, and the handle under it makes it larger or smaller (double-click the handle to reset it; the plot stays square). Set **Colour** to **FlowSOM 1 (clusters)**. The legend under the plot lists the clusters by id and name ("1 B-cells IgM+", "16 NK cells"). The islands of the map are the populations: the island at the top right is the B cells (clusters 1 and 2), the large pink region at the top left the CD4 T cells (11), the grey band through the middle the CD8 T cells (8), the cyan region at the bottom the NK cells (16), the green region on the right the monocytes (3), with the DC (5) and the surface- cells (10) as narrow strips below it.

![UMAP coloured by the merged FlowSOM clusters](img/cytof-bcrxl/29-umap-clusters.png)

35. **Colour by pS6.** The embedding was computed on lineage markers only, so you can colour it by a signalling marker without circularity. Set **Colour** to **pS6(Yb172)Dd · pS6** and **Sample** to `PBMC8_30min_patient3_BCR-XL`, then to `PBMC8_30min_patient3_Reference`. The colour scale is the arcsinh scale of pS6 (0, 10, 100 counts); read the legend under the plot. (The **Colour** menu also offers **Sample**, **Condition** and **Patient**; **Condition** colours the whole map by BCR-XL and Reference, but to see pS6 in each condition you pick a sample, as here.) In the BCR-XL sample the B-cell island (top right) is yellow-green; in the Reference sample it is dark teal and purple. The other islands stay dark in both.

![pS6 in donor P3, BCR-XL](img/cytof-bcrxl/30-umap-ps6-bcrxl.png)

![pS6 in donor P3, Reference](img/cytof-bcrxl/31-umap-ps6-reference.png)

### A paired chart of pS6 in B cells

36. Open **Tables**, press **+** (New blank table) next to **Tables** and rename the table (the **Table name** box in the Inspector) `pS6 in B cells`. In the toolbar choose **Population** `B-cells IgM+`, **Statistic** `Median`, the parameter `pS6(Yb172)Dd · pS6` and **Space** `Space: scale (as displayed)` (so that the numbers are on the arcsinh scale of the Differential analysis), and press **Add column**. Do the same for `B-cells IgM-`. The columns are headed "B-cells IgM+ · Median (pS6(Yb172)Dd · pS6) (arcsinh, cofactor 5)", naming the scale. The table has 16 rows, one per sample, with a Group column. For B-cells IgM+ the median pS6 goes from 1.1 - 1.8 in the Reference samples to 3.5 - 4.3 in the BCR-XL samples; the means are 1.507 and 3.915, the numbers of Part 4.

![Median pS6 in B cells per sample](img/cytof-bcrxl/32-table-ps6.png)

37. Click the **Charts** tab, then **New chart**. Type `B-cells IgM+ pS6` in the chart name box. Set **Group by** to `Group` and the chart type to `Paired (before / after)`, and tick **Tests** under **Statistics**. FlowState chooses the pairing key itself: the menu reads `Paired by: tag Patient`, which is the right key. (Always check it; a key that is not one-to-one is refused with a message.) The bracket shows `****`. The statistics table under the chart lists the paired t-test (t = 18.3, 7 degrees of freedom, p = 3.6e-7, difference 2.41, 95 % CI 2.10 to 2.72) and the exact Wilcoxon signed-rank test (p = 0.00781, the smallest possible with 8 pairs). The t-test p value is the same as the unadjusted p of the Differential analysis row (3.6e-7).

![Median pS6 in B-cells IgM+, paired by patient](img/cytof-bcrxl/33-chart-ps6-paired.png)

### Make the figure

38. Open **Gating**, click `PBMC8_30min_patient3_BCR-XL`, then open **Layout** and press **Create layout from current gating plot**. A page appears with one plot and, above it, a text item that prints the sample name (its text is the token `{sample}`). Select the plot. In the Inspector set the **X axis** parameter to `UMAP 1_1` and the **Y axis** parameter to `UMAP 1_2` (set both, then the **Plot type** menu offers **Density**; choose it).
39. Set the position and size of the plot in the Inspector (**X**, **Y**, **W**, **H**, in page units on the A4 landscape page): 36, 110, 340, 340. In **Add to page**, choose `B-cells IgM+ pS6` from the **Chart…** menu and set it to 400, 110, 340, 340. Then click the sample-name text item at the top of the page and replace its **Text** with a title, for example "BCR-XL cross-linking: UMAP of the lineage markers ({sample}) and median pS6 in B-cells IgM+ of all eight patients" (`{sample}` prints the page's sample; the hint under the box lists the other tokens), and set it to 36, 50, 700, 40. (Reusing that item matters: left where it was, it would print through the chart's own title.)

![The finished layout page](img/cytof-bcrxl/34-layout-editor.png)

40. Press **Export**. The menu offers **All pages as PDF (this sample)**, **This page as SVG**, **This page as PNG**, **Copy page as PNG**, **All pages, all samples as one PDF** and **All pages, all samples as PNG zip**, with a **Resolution** (150, 300 or 600 dpi) and **PNG covers** (Content only or Whole page).

![The export menu](img/cytof-bcrxl/35-export-menu.png)

41. Save the project with Ctrl+S (or **Save project…**). It is one `.flowstate` file that holds the files, tags, groups, scales, gates, analyses (settings and seeds), tables, charts and layouts (about 22.5 MB here). Browsers that can write to a chosen file ask where; others save a copy to Downloads and say so. The first save suggests a name: the project's own, else its group when it has just one, else the first sample, so here "Saved a copy to Downloads (PBMC8_30min_patient1_BCR-XL.flowstate)". The project is also autosaved in the browser, and the status bar shows "Autosaved just now".

> The results of FlowSOM and UMAP are stored in the project file, so after you reopen the project or reload the page the runs show **Done** at once, with the same clusters and map; nothing is computed again.

---

## What you found

- **B cells respond most to BCR cross-linking.** In B-cells IgM+ the median pS6 rises from 1.51 to 3.91 (arcsinh units; about 11 to 125 ion counts; paired t-test p = 3.6e-7, all 8 patients), pPlcg2 from 0.84 to 2.56, pErk from 0.27 to 1.55 and pAkt from 2.30 to 2.98. B-cells IgM- respond in the same way (pS6 0.46 to 3.69). These are the signalling steps downstream of the B-cell receptor.
- **Monocytes respond too, with a smaller change**: pS6 up by 1.33, pErk and pAkt by about 0.5. T cells, NK cells and DC move by 0.2 to 0.6 in pS6, pErk, pAkt and pLat, which is an order of magnitude smaller than in B cells, though consistent across patients.
- **Not every marker went up.** pNFkB and pBtk are lower in BCR-XL in all eight populations (pNFkB by 0.6 to 1.2 units, pBtk by 0.3 to 0.6), and pSlp76 and pp38 in almost all. The paper's all-cell analysis (its Figure 26) sees the same drops. Neither the paper nor this tutorial explains them.
- **The composition of the blood sample changes**: B cells and CD4 T cells are a smaller share after BCR-XL (B-cells IgM+ 4.5 to 2.8 %, CD4 T cells 39.7 to 31.9 %), NK cells, DC and CD8 T cells a larger one (NK cells 9.0 to 11.2 %, CD8 T cells 27.1 to 36.9 %). Because the shares add up to 100 %, one population falling pushes the others up, so these six changes are probably not six independent events.
- **Same conclusions as the paper.** The same 6 of 8 populations change in abundance, the same markers dominate in the same populations, and the two analyses call 48 of the paper's 50 strongest cluster-marker combinations significant in the same direction.

## How this compares with the paper

| What | Paper | FlowState | Match |
| --- | --- | --- | --- |
| Cells, markers, scale | 172,791 cells; 10 lineage markers; arcsinh 5 | the same | ✓ |
| Clustering | FlowSOM 10 x 10, ConsensusClusterPlus to 20, seed 1234 | FlowSOM 10 x 10, consensus metaclustering to 20, seed 1234 | ✓ settings; the clusters themselves differ |
| Populations | 8 populations named by an expert; merge table `PBMC8_cluster_merging1.xlsx` (not reproducible here: its ids belong to the paper's clusters) | 8 populations from my own merge of 20 metaclusters | ≈ 6 of 8 sizes within 1.5 percentage points; CD8 T cells 32.0 % against 29.1 %, NK cells 10.1 % against 14.0 % |
| DA, populations significant | 6 of 8 (patient-paired GLMM) | 6 of 8 (binomial GLMM; also paired t-test and Wilcoxon) | ✓ same six, same directions |
| DA, without pairing | 3 of 8 | 3 of 8 (binomial GLMM; 0 of 8 with Welch or Mann-Whitney) | ✓ with the GLMM (B-cells IgM+, CD8 and CD4 T-cells) |
| DS, rows significant (112) | 84 (with patient), 44 (without) | 73 (paired t), 75 (Wilcoxon), 39 (unpaired) | ≈ fewer, but the same pattern |
| DS, top 50 combinations (its Figure 24) | all significant | 48 of 50 significant, same direction | ✓ |
| DS, B-cells IgM+, the 5 markers it prints | 4 significant, pStat1 not | 3 significant (pStat5 not) | ≈ 4 of 5 the same call |
| DS, all cells (14 markers) | 12 significant; pStat1 and pStat5 not | 11 significant (pPlcg2 not); pStat1 and pStat5 not | ≈ |
| p values (DS) | very small (6.7e-11 for pNFkB in B-cells IgM+) | much larger (adjusted 0.0023) | ✗ different scale |

Where the two differ, and why:

- **The clusters are different.** The same seed in a different implementation gives different clusters, and I merged them myself. The paper's merging table maps its own cluster ids to its populations and cannot be reused. The populations agree in markers and mostly in size, but the boundaries are not the same cells. I did not test how stable the result is across seeds; the paper recommends doing so.
- **The tests are different.** The paper fits mixed models to the counts (DA) and to the medians (DS) and gets p values from the model. FlowState runs a paired t-test (or Wilcoxon test) on one number per sample and pair. For state, the paper's p values are much smaller than a paired t-test gives on the same data: from the medians printed in the paper's topTable (the five B-cells IgM+ markers above) I get a paired t-test p of 3.2e-4 for pNFkB, where the paper prints 6.7e-11. The paper's mixed-model p values are presumably not based on a t distribution with 7 degrees of freedom; I did not check how they are computed. Since FlowState's p values are larger, FlowState calls fewer rows significant (73 against 84).
- **The abundance test is now the same kind of model.** FlowState's default models the counts with the total number of cells of each sample in the model, a patient effect and a sample effect, as the paper does; with the simple tests (percentages, one per sample, equal weight) the unpaired comparison found nothing, and with the GLMM it finds 3 of 8 as the paper does. Its p values are of a similar kind but not equal, because the clusters differ.
- **The filters are different.** The paper keeps a cluster for the DS test if it has at least 3 cells in at least half the samples. FlowState needs at least 10 events in the cluster in each sample of a pair; the 14 rows of the DC population have only 7 pairs because of this, and all other rows have 8.
- **What I could not reproduce:** the paper's per-sample, per-cluster medians for every cluster and marker (only five rows are printed), and the DS result of all 112 rows (only the top 50 are in its Figure 24, read by eye).

## Next steps

- Cluster again with another seed, or with 12 metaclusters (the paper gives a merge for 12 metaclusters in `PBMC8_cluster_merging2_v3.xlsx`, also with its own ids), and see which populations and which DA and DS results stay.
- Move metaclusters 8 and 13 into NK cells (or leave them out of the merge) and see what that does to the NK and CD8 results.
- Add the pS6, pNFkB and pBtk medians for every population to a table and look at the patients one by one.
- Test with **Wilcoxon signed-rank** in the Differential analysis, and use **Export CSV** to take the full table (all 112 rows) into a spreadsheet.
- Use **Layout > All pages, all samples as one PDF** to export a page for each of the 16 samples.

## Where the data come from

- Bodenmiller B, Zunder ER, Finck R, Chen TJ, Savig ES, Bruggner RV, Simonds EF, Bendall SC, Sachs K, Krutzik PO, Nolan GP. Multiplexed mass cytometry profiling of cellular states perturbed by small-molecule regulators. *Nature Biotechnology* 30, 858-867 (2012). <https://doi.org/10.1038/nbt.2317>
- Nowicka M, Krieg C, Crowell HL, Weber LM, Hartmann FJ, Guglietta S, Becher B, Levesque MP, Robinson MD. CyTOF workflow: differential discovery in high-throughput high-dimensional cytometry datasets. *F1000Research* 6:748 (2017). <https://doi.org/10.12688/f1000research.11622.3>

The 16 FCS files are the files that accompany the CyTOF workflow; they were obtained from the authors' download page. `sample_table.csv` was written for this tutorial from the file names.
