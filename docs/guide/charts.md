# Charts

A chart compares a statistic between groups of samples: a box, bar, strip, violin or paired before/after plot per group, one point per sample, with optional significance tests. Open **Tables**, pick a table and choose the **Charts** tab.

The controls are in three folds under the chart tabs: **Data**, **Statistics** and **Figure** (folded until you need it). In a 1280 × 720 window Data and Statistics take one row each, with the Figure header on the Statistics row; everything that is set once per figure (size, text, colours, gridlines, legend, y range, panels, error bars, mean overlay, SVG options) is inside Figure. The drawing under them is the exported figure scaled to fit the pane, so what you export is what you see.

## What is charted

- **Columns.** Every column of the table is a statistic (for example "% of parent of CD4+ Treg", "Median of CD25 in CD4+", a count). Tick the ones to chart under **Columns**. With several columns choose **Panel: one per column** (each panel has its own axis) or **Grouped on one axis** (the columns side by side inside each group, one colour per column, a legend; the columns should share a unit).
- **Group by.** One group per value of the group, a FCS keyword (`$SRC`, `Condition`) or a tag, or **No grouping** (all samples form one group, one point per sample).
- **Group order.** Groups are alphabetical (document order when grouped by group). **Group order** lists them with up and down buttons; the order is saved with the chart, groups not in it go last, **Alphabetical** resets it. The order is stored by the group's id (or the keyword value), so renaming a group keeps its place. Editing a keyword value does too: when a value of the order has vanished and a new value holds the same samples (Stim edited to Treated on every Stim sample), the new value takes the old one's position, colour, control and normalisation. If only some of the samples were edited the old value still exists and the new one is a new group, listed last. Brackets and the statistics table follow the order.
- **Type.** Box, bar (mean with SD or SEM), strip (every sample, line at the mean, optionally with SD or SEM whiskers), violin, or **Paired**. Samples are shown over boxes, bars and violins unless switched off.
- **Paired.** One dot per sample, groups along the x axis, a line joining the dots that share the pairing key, and the paired test. Choosing the type picks a keyword such as `Donor` as the pairing key if none is set (change it under **Pair samples by**).
- **Y label.** Above the figure. The default is built from the column: "CD25+ (% of parent)" for a percentage, "Events" or "CD4+ (events)" for a count, "Median FI of CD69 in CD4+" for a value statistic. Type your own to replace it.
- **Axis.** Starts at 0 for percentages, counts and bars. **Log** draws a log10 axis; values at or below 0 cannot be placed on it, so they are drawn as hollow markers pinned at the axis floor with a note ("2 values ≤ 0 shown at the floor"); box, bar and violin summaries use the positive values only, and tests still use every value. If every value is at or below 0 the panel says so instead of showing "n=0".
- **Normalise to** (Figure fold). Divides every value by the mean of a group (fold change) or subtracts it (difference) before plotting and testing. The axis title and a note say so ("..., fold of Ctrl").

Charts are saved in the project, can be undone, and are listed in the command palette ("Open chart: ...", "New statistics chart").

## Samples without a value

A sample whose table cell has no value (its statistics are not computed, failed, or the parent population is empty) is not plotted and not tested; the figure says "1 sample has no value (ctrl_d3)" and the n under each group counts only the samples that have one. The summary and the tests use the same values as the plot.

## Figure size and export

The chart has its own size, independent of the window:

- **Figure size**: default 90 × 60 mm for one panel, 140 mm wide for two panels and 180 mm for three or more (a size you set is kept); presets Single column 85 mm and Double column 180 mm; or type **Width mm** and **Height mm**.
- **Font pt**: the base text size (default 8 pt). Tick labels, group names, n labels, axis titles, bracket text and line widths all derive from it.
- Several panels share the figure (up to three per row, each at least 14 text heights wide); widen the figure when they look cramped.

**Save SVG** writes the figure at exactly this size in millimetres (the SVG has `width="90mm"`, a point viewBox, real text elements and the font embedded). **Save PDF** is a one-page PDF of the same size. **Save PNG** and **Copy as PNG** render it at 300 or 600 dpi (choose under Figure); the PNG records its dpi, so it imports at its size in millimetres. The same chart exported from a 1280 × 720 window and from a 1920 × 1080 window is byte-identical. On a layout page a chart item uses its own box and keeps the chart's font sizes.

**Embed font (SVG)** (default on) writes the Liberation font into the SVG as an `@font-face`; Illustrator and Inkscape ignore embedded web fonts and use their own, so untick it to get a plain `font-family` you can restyle there (the PDF always embeds its font, PNG is rendered with it). **Transparent background (SVG)** (default off) leaves out the white background rectangle; the preview, PNG and PDF keep their white paper.

Other figure options (Figure fold): **Panels** and **Error bars** (SD or SEM, bar charts), **Gridlines**, **Legend**, **Y min / Y max** (empty = automatic with 5 % headroom), per-group **colour and marker** (circle, square, triangle, diamond) and a per-chart **palette** under **Colours and markers**, **Mean overlay** for strip and paired plots (mean line, mean ± SD, mean ± SEM), and for brackets: **stars**, the **p value** ("p = 0.0030", "p < 0.001") or both, **Hide ns**, and **Comparisons shown** (a checkbox per pair; default every comparison up to six, then only the significant ones). Box, bar and violin outlines are darkened until they have 3:1 contrast against white, so pale colours keep a visible outline; fills use 25 % opacity.

## What the marks are

- **Box.** Line = median, box = first to third quartile (linear interpolation between order statistics, as numpy and R type 7). Whiskers reach the most extreme value within 1.5 x IQR of the box (Tukey); open circles beyond them are outliers.
- **Bar.** Mean, with SD (n - 1) or SEM = SD / sqrt(n).
- **Violin.** Gaussian kernel density, bandwidth 0.9 x min(SD, IQR / 1.34) x n^(-1/5) (Silverman), limited to the data range; line = median. A group with fewer than 4 values is drawn as a box (a density of two or three points means nothing) and the figure notes it.

## Statistics (off by default)

Switch **Tests** on (the **Statistics** checkbox) to draw brackets above the groups and list every comparison in a table under the chart: series, groups, n of each group, test, statistic, df, p, adjusted p, the difference (first minus second) with its 95 % CI, and an effect size. Brackets show `ns` (p >= 0.05), `*` (< 0.05), `**` (< 0.01), `***` (< 0.001), `****` (< 0.0001) or the p value; hover one for the numbers. All pairwise tests are two-sided ("Welch t-test (two-sided)").

**Display and copy.** The table shows p with 3 significant figures from 0.001 (0.00297) and 2 below (4.1e-5). **Copy stats table** writes full precision (`%.6g`) with columns statistic, df, p, adjusted_p, adjustment, difference, ci95_low, ci95_high, ci_method, effect_size, effect_name and note. Adjusted p is always given: with two groups, or when an adjustment leaves a p unchanged, it equals p.

| Situation | Parametric choice | Non-parametric choice |
| --- | --- | --- |
| Two groups | Welch's t-test | Mann-Whitney U |
| More than two groups | one-way ANOVA (F), then pairwise Welch | Kruskal-Wallis (H), then pairwise Mann-Whitney |
| Paired, two groups | paired t-test | Wilcoxon signed-rank |
| Paired, three or more | repeated-measures ANOVA (Greenhouse-Geisser), then paired t | Friedman, then Wilcoxon |

With two groups both tests of the pair are listed; the bracket uses the one chosen under **Test**. With more than two groups the omnibus test is written above the plot and the pairwise p values are adjusted by **Benjamini-Hochberg** (false discovery rate, default), **Holm** (step-down, controls the family-wise error rate), **Tukey HSD** (all pairs, pooled variance; parametric, unpaired) or **Šidák** (single step, 1 - (1 - p)^m) or **Dunnett** (every group against a control group chosen under **Control**; parametric, unpaired). Tukey HSD and Dunnett rows also give a simultaneous 95 % CI of the difference (the interval that matches the adjusted p, wider than the t interval). A bracket shows the adjusted p. With more than six comparisons only significant brackets are drawn by default; with more than ten groups only the significant ones are ever drawn (a note says so); the table has them all.

### Two-way ANOVA

**Pair samples by** also lists **Two-way with <keyword>**: the groups (**Group by**) are factor 1 and the chosen keyword or tag is factor 2 (for example Condition and Sex). The statistics table gets three rows above the pairwise ones: factor 1, factor 2 and their interaction, each with F, df (effect, error), p and partial eta-squared. Sums of squares are type II (each main effect after the other factor, no interaction term in that model; the interaction after both), so unbalanced designs are handled. Samples without a value of the second factor are left out (a note says how many). Without replicates in the cells (one sample per cell) the interaction cannot be tested and is left out. It needs the parametric test and unpaired groups; no interaction plot is drawn.

### Normality

The summary table has a **Shapiro-Wilk p** per group (n >= 3, some spread; Royston's approximation, as in R and scipy). When the parametric test is chosen and a group has p < 0.05 a note under the chart names the groups and suggests the rank tests (Mann-Whitney / Kruskal-Wallis, Wilcoxon / Friedman). It is a hint, not a gate: with n of 3 or 4 the test has almost no power.

### Pairing

Choose **Pair samples by** a keyword or tag (for example `Donor`): samples with the same value are matched across groups. The key must name **exactly one sample in every group**. Otherwise no paired test is run: the chart shows, for example, "Pairing by Donor is not one-to-one: D1 has 2 Stim samples; d5 has no Ctrl", and the table **Samples left out** lists the samples involved. A sample is never used twice. A keyword that is the same for every sample ($TOT, $CYT) is refused the same way.

**Average replicates per key** (next to Pair samples by) is the explicit alternative: the replicates of a key are averaged, the tests run on the means, and n is the number of keys; keys that are missing from a group are left out and listed. Three or more paired groups use the repeated-measures ANOVA or Friedman test over the keys present in all groups.

### Small groups and degenerate data

- A group with fewer than 2 values is left out of every test, with a note ("C has n = 1: left out of the tests"); it never gets an "n/a" row or bracket. Eight groups of one sample give a note and no rows.
- When every value of a comparison is equal the p value is 1 and a note says so ("all values are equal, p = 1"). A comparison with no variance but different means, or paired differences that are all identical, has no p value ("n/a", no bracket).
- Wilcoxon and paired t need at least 2 pairs.
- Tukey and Dunnett need the parametric unpaired design; otherwise Benjamini-Hochberg is used and a note says so.

### Formulas

- **Welch:** t = (mean A - mean B) / sqrt(sA^2/nA + sB^2/nB), df by Welch-Satterthwaite: (sA^2/nA + sB^2/nB)^2 / ((sA^2/nA)^2/(nA-1) + (sB^2/nB)^2/(nB-1)). Two-sided p from Student's t. 95 % CI of the difference: diff ± t(0.975, df) x SE. Effect size **Hedges g** = J x diff / s_pooled with s_pooled^2 = ((nA-1) sA^2 + (nB-1) sB^2) / (nA + nB - 2) and the small-sample correction J = 1 - 3 / (4 df - 1), df = nA + nB - 2 (Hedges 1981).
- **Mann-Whitney:** U1 = R1 - nA(nA + 1)/2 from mid-ranks, statistic U of the first group. With at most 20 values per group and no ties, p is exact: twice the lower tail of the permutation distribution of U (counted by recursion), capped at 1. Otherwise normal approximation with tie correction, z = (max(U1, U2) - nAnB/2 - 0.5) / s, s^2 = nAnB/12 x ((n + 1) - sum(t^3 - t) / (n(n - 1))), with continuity correction. The difference is the **Hodges-Lehmann** shift (median of all nA x nB differences A - B); its 95 % CI inverts the test: between the (c+1)th smallest and the (c+1)th largest difference, c the largest cut with 2 P(U <= c) <= 0.05 (exact distribution), or c = ceil(nAnB/2 - 1.96 s - 0.5) - 1 (normal approximation, Hodges and Lehmann 1963; Moses). Effect size **rank-biserial r** = 2 U1 / (nA nB) - 1, positive when A tends to be larger (Wendt 1972; Kerby 2014).
- **Paired t:** t = mean(d) / (SD(d) / sqrt(n)), df = n - 1, d = A - B; CI mean(d) ± t(0.975, n-1) SD(d)/sqrt(n). Effect size Hedges g of paired data: d_z = mean(d) / SD(d), times J with df = n - 1.
- **Wilcoxon signed-rank:** zero differences dropped; statistic min(T+, T-). Exact (twice the lower tail of the distribution of the rank sum over all sign patterns) for n <= 25 without ties; otherwise z = (|T - n(n + 1)/4| - 0.5) / s, s^2 = n(n + 1)(2n + 1)/24 - sum(t^3 - t)/48. The difference is the Hodges-Lehmann estimate, the median of the Walsh averages (d_i + d_j)/2, i <= j; the CI is between the (c+1)th smallest and (c+1)th largest Walsh average with c from the exact (or normal) distribution of T+ as above. Effect size matched-pairs rank-biserial r = (T+ - T-) / (n(n + 1)/2) (Kerby 2014).
- **ANOVA:** F = (SSB / (k - 1)) / (SSW / (N - k)), upper tail of F(k - 1, N - k); effect size eta-squared = SSB / SST.
- **Kruskal-Wallis:** H = 12 / (N(N + 1)) x sum(R_i^2 / n_i) - 3(N + 1), divided by 1 - sum(t^3 - t) / (N^3 - N); upper tail of chi-square with k - 1 df; effect size epsilon-squared = H / (N - 1) (Tomczak and Tomczak 2014).
- **Repeated-measures ANOVA:** F = MS(condition) / MS(error) with df (k - 1, (k - 1)(n - 1)); the p value uses Greenhouse-Geisser corrected df, epsilon = (sum of eigenvalues)^2 / ((k - 1) x sum of squared eigenvalues) of the double-centred covariance matrix of the conditions (computed in closed form), bounded below by 1/(k - 1); for two conditions epsilon = 1. The df column shows the corrected df; the copied table's note column carries epsilon and the uncorrected p. Effect size partial eta-squared = SS(condition) / (SS(condition) + SS(error)) (Greenhouse and Geisser 1959).
- **Friedman:** ranks within each subject (mid-ranks), chi-square = 12 / (n k (k + 1)) x sum(R_j^2) - 3 n (k + 1), divided by the tie correction 1 - sum(t^3 - t) / (n k (k^2 - 1)), k - 1 df; Kendall's W = chi-square / (n (k - 1)) (Friedman 1937).
- **Tukey HSD** (Tukey-Kramer for unequal n): q = |mean_i - mean_j| / sqrt(MSE/2 x (1/n_i + 1/n_j)); adjusted p = P(Q >= q) of the studentized range with k means and N - k df, integrated numerically (Gauss-Legendre over the range density and the chi distribution of the pooled SD). The unadjusted p is the pooled-variance t-test p. Statistic shown: q.
- **Dunnett** (many-to-one): t_j = (mean_c - mean_j) / sqrt(MSE (1/n_c + 1/n_j)); adjusted p = P(max_j |T_j| >= |t|) for the multivariate t with correlations sqrt(n_i n_j / ((n_i + n_c)(n_j + n_c))) and N - k df, integrated numerically through the single-factor representation (Dunnett 1955).
- **Tukey and Dunnett confidence intervals:** diff ± q(0.95; k, N - k) / sqrt 2 x sqrt(MSE (1/n_i + 1/n_j)) for Tukey, q the upper 5 % point of the studentized range found by numerically inverting the range distribution above; diff ± d x sqrt(MSE (1/n_c + 1/n_j)) for Dunnett, d the 5 % point of the max-|t| distribution, found by inverting the same multivariate-t integral used for p. Both are simultaneous for the family.
- **Šidák:** 1 - (1 - p)^m over the m comparisons that have a p value.
- **Two-way ANOVA (type II):** SS(A) = RSS(1 + B) - RSS(1 + A + B), SS(B) = RSS(1 + A) - RSS(1 + A + B), SS(A x B) = RSS(1 + A + B) - RSS(1 + A + B + A x B), RSS the residual sum of squares of the linear model with treatment-coded factors (rank-revealing Gram-Schmidt, so empty cells lower the df instead of failing); F = (SS / df) / (RSS(full) / df error); partial eta-squared = SS / (SS + SS error).
- **Shapiro-Wilk:** W = (sum a_i x_(i))^2 / sum (x_i - mean)^2 with Royston's (1995, algorithm AS R94) coefficients a_i and normalising transformation of 1 - W; exact for n = 3.
- **Benjamini-Hochberg:** p(i) x m / i with a running minimum from the largest p down. **Holm:** (m - i + 1) x p(i) with a running maximum from the smallest p up (i = rank, m = comparisons).

The implementation (`packages/ui/src/views/charts/stats.ts`, `compare.ts`, `multcomp.ts`) is checked against scipy on 64 reference cases to 1e-6 (`stats.reference.json`, made by `demo/beta/fix/charts6_ref.py`): Welch, Mann-Whitney, paired t, Wilcoxon, ANOVA, Kruskal-Wallis, Benjamini-Hochberg and Holm with their statistics, p, df, CIs (scipy's t interval; the Hodges-Lehmann intervals are found by inverting scipy's exact tests over shifts) and effect sizes; repeated-measures ANOVA (F from nested linear models, epsilon from eigenvalues), Friedman, Tukey HSD with its confidence intervals (`scipy.stats.tukey_hsd`), Dunnett with its confidence intervals (`scipy.stats.dunnett`, which integrates quasi-randomly: p within 5e-4, the interval within 0.1 % of its width), Šidák, Shapiro-Wilk (`scipy.stats.shapiro`, W to 1e-6, p to 1e-5), two-way ANOVA (type II sums of squares from nested linear models in numpy) and the replicate-averaged paired case. Hedges g and the rank-biserial correlations are the formulas above (checked by hand on the reference data).

References: Welch BL (1947) Biometrika 34:28. Mann HB, Whitney DR (1947) Ann Math Stat 18:50. Wilcoxon F (1945) Biometrics Bull 1:80. Hodges JL, Lehmann EL (1963) Ann Math Stat 34:598. Kruskal WH, Wallis WA (1952) JASA 47:583. Friedman M (1937) JASA 32:675. Greenhouse SW, Geisser S (1959) Psychometrika 24:95. Benjamini Y, Hochberg Y (1995) J R Stat Soc B 57:289. Holm S (1979) Scand J Stat 6:65. Tukey JW (1949) Biometrics 5:99; Kramer CY (1956) Biometrics 12:307. Dunnett CW (1955) JASA 50:1096. Šidák Z (1967) JASA 62:626. Shapiro SS, Wilk MB (1965) Biometrika 52:591; Royston P (1995) Appl Stat 44:547. Hedges LV (1981) J Educ Stat 6:107. Kerby DS (2014) Comprehensive Psychology 3:11.IT.3.1. Tomczak M, Tomczak E (2014) Trends in Sport Sciences 1:19. Tukey JW (1977) Exploratory Data Analysis. Silverman BW (1986) Density Estimation.

## Charts on layout pages

In the layout editor, **Add to page > Chart** lists the project's saved charts (it is disabled, with a hint, while there are none). The chart is drawn on the page in the item's box with the chart's own text size (Figure > Font pt), in PDF, SVG and PNG as on screen, once per page (a chart spans samples, so iterating over samples does not repeat its data). The inspector has a chart picker, the box and a switch for the chart's name above it. If the chart is deleted the item stays as a note ("Chart was deleted") and exports skip it, naming it in the export summary.

## Copying

**Copy data** puts the long table (sample, group, series, value) on the clipboard as TSV; **Copy stats table** the comparison table at full precision. The summary table under the chart (n, mean, SD, SEM, median, quartiles per group) is the chart's text alternative.
