# Charts

A chart compares a statistic between groups of samples: a box, bar, strip or violin per group, one point per sample, with optional significance tests. Open **Tables**, pick a table and choose the **Charts** tab.

## What is charted

- **Columns.** Every column of the table is a statistic (for example "% of parent of CD4+ Treg", "Median of CD25 in CD4+", a count). Tick the ones to chart under **Columns**; each gets its own panel with its own axis. Values come straight from the table, so a chart always agrees with it.
- **Group by.** One group per value of the group, a FCS keyword (`$SRC`, `Condition`) or a tag, or **No grouping** (all samples form one group, one point per sample).
- **Group order.** Groups are alphabetical (document order when grouped by group). **Group order** lists them with up and down buttons; the order is saved with the chart, groups not in it go last, **Alphabetical** resets it. Brackets and the statistics table follow the order.
- **Type.** Box, bar (mean with SD or SEM), strip (every sample, line at the mean) or violin. Samples are shown over boxes, bars and violins unless switched off.
- **Axis.** Labelled with the statistic and its unit (% or events). It starts at 0 for percentages, counts and bars. **Log scale** draws a log10 axis; values at or below 0 cannot be placed on it, so they are drawn as hollow markers pinned at the axis floor with a note ("2 values ≤ 0 shown at the floor"); box, bar and violin summaries use the positive values only, and tests still use every value.

Charts are saved in the project, can be undone, and are listed in the command palette ("Open chart: ...", "New statistics chart").

## What the marks are

- **Box.** Line = median, box = first to third quartile (linear interpolation between order statistics, as numpy and R type 7). Whiskers reach the most extreme value within 1.5 x IQR of the box (Tukey); open circles beyond them are outliers.
- **Bar.** Mean, with SD (n - 1) or SEM = SD / sqrt(n).
- **Violin.** Gaussian kernel density, bandwidth 0.9 x min(SD, IQR / 1.34) x n^(-1/5) (Silverman), limited to the data range; line = median.

## Statistics (off by default)

Switch **Statistics** on to draw brackets above the groups and list every comparison in a table under the chart (series, groups, n of each group, test, statistic, p, adjusted p). Brackets show `ns` (p >= 0.05), `*` (< 0.05), `**` (< 0.01), `***` (< 0.001), `****` (< 0.0001); hover one for the numbers. All tests are two-sided.

| Situation | Parametric choice | Non-parametric choice |
| --- | --- | --- |
| Two groups | Welch's t-test | Mann-Whitney U |
| More than two groups | one-way ANOVA (F), then pairwise Welch | Kruskal-Wallis (H), then pairwise Mann-Whitney |
| Paired (see below) | paired t-test | Wilcoxon signed-rank |

With two groups both tests are listed; the bracket uses the one chosen under **Test**. With more than two groups the omnibus test is written above the plot and the pairwise p values are adjusted for multiple comparisons by **Benjamini-Hochberg** (false discovery rate, default) or **Holm** (step-down, controls the family-wise error rate); a bracket shows the adjusted p. With more than six comparisons only significant brackets are drawn; the table has them all.

**Pairing.** Choose **Paired by** a keyword or tag (for example `$SRC` = donor): samples with the same value are matched across groups, pairs missing from either group are left out, and the paired tests are used.

### Formulas

- Welch: t = (mean A - mean B) / sqrt(sA^2/nA + sB^2/nB), with Welch-Satterthwaite degrees of freedom. Two-sided p from Student's t.
- Mann-Whitney: U1 = R1 - nA(nA + 1)/2 from mid-ranks, statistic U of the first group. With at most 20 values per group and no ties, p is exact: twice the lower tail of the permutation distribution of U (counted by recursion), capped at 1. Otherwise normal approximation with tie correction, z = (max(U1, U2) - nAnB/2 - 0.5) / s, s^2 = nAnB/12 x ((n + 1) - sum(t^3 - t) / (n(n - 1))), with continuity correction.
- Paired t: t = mean(d) / (SD(d) / sqrt(n)), df = n - 1, d = A - B.
- Wilcoxon signed-rank: zero differences dropped; statistic min(T+, T-). Exact (twice the lower tail of the distribution of the rank sum over all sign patterns) for n <= 25 without ties; otherwise z = (|T - n(n + 1)/4| - 0.5) / s, s^2 = n(n + 1)(2n + 1)/24 - sum(t^3 - t)/48.
- ANOVA: F = (SSB / (k - 1)) / (SSW / (N - k)), upper tail of F(k - 1, N - k).
- Kruskal-Wallis: H = 12 / (N(N + 1)) x sum(R_i^2 / n_i) - 3(N + 1), divided by 1 - sum(t^3 - t) / (N^3 - N); upper tail of chi-square with k - 1 degrees of freedom.
- Benjamini-Hochberg: p(i) x m / i with a running minimum from the largest p down. Holm: (m - i + 1) x p(i) with a running maximum from the smallest p up (i = rank, m = comparisons).

The implementation (`packages/ui/src/views/charts/stats.ts`) is checked against scipy on 31 reference cases to 1e-6 (`stats.reference.json`, made by `demo/beta/fix/charts6_ref.py`).

References: Welch BL (1947) Biometrika 34:28. Mann HB, Whitney DR (1947) Ann Math Stat 18:50. Wilcoxon F (1945) Biometrics Bull 1:80. Kruskal WH, Wallis WA (1952) JASA 47:583. Benjamini Y, Hochberg Y (1995) J R Stat Soc B 57:289. Holm S (1979) Scand J Stat 6:65. Tukey JW (1977) Exploratory Data Analysis. Silverman BW (1986) Density Estimation.

## Charts on layout pages

In the layout editor, **Add to page > Chart** lists the project's saved charts (it is disabled, with a hint, while there are none). The chart is drawn on the page with the layout's fonts, in PDF, SVG and PNG as on screen, once per page (a chart spans samples, so iterating over samples does not repeat its data). The inspector has a chart picker, the box and a switch for the chart's name above it. If the chart is deleted the item stays as a note ("Chart was deleted") and exports skip it, naming it in the export summary.

## Export

**Copy as PNG**, **Save SVG** and **Save PDF** draw the same chart (the fonts of layout plots, text kept as text, fonts embedded). **Copy data** puts the long table (sample, group, series, value) on the clipboard as TSV; **Copy stats table** the comparison table. The summary table under the chart (n, mean, SD, SEM, median, quartiles per group) is the chart's text alternative.
