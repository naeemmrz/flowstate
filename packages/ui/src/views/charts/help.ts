export const CHART_HELP =
  'Box: line = median, box = quartiles (Q1 to Q3), whiskers reach the most extreme value within 1.5 x IQR of the box, open circles are outliers. ' +
  'Bar: mean with SD or SEM (n - 1). Strip: every sample, line = mean (optionally with SD or SEM). Violin: Gaussian kernel density (Silverman bandwidth), line = median; groups with fewer than 4 values are drawn as a box. Paired: one dot per sample, joined by the pairing key. ' +
  'Tests (two-sided): Welch t-test and Mann-Whitney U for two groups (U is exact for up to 20 per group without ties, else a normal approximation with tie correction); ' +
  'one-way ANOVA or Kruskal-Wallis for more groups, then pairwise Welch or Mann-Whitney tests with Benjamini-Hochberg, Holm, Tukey HSD or Dunnett (against a control) adjustment; ' +
  'paired t-test or Wilcoxon signed-rank (exact up to n = 25) when samples are paired by a keyword, with repeated-measures ANOVA (Greenhouse-Geisser) or Friedman for three or more conditions. ' +
  'A pairing key must name exactly one sample per group, otherwise the paired test is not run. Groups with fewer than 2 values are left out of the tests. ' +
  'Brackets: ns p >= 0.05, * < 0.05, ** < 0.01, *** < 0.001, **** < 0.0001 (hover for the p value). The statistics table gives df, the 95 % CI of the difference and an effect size; Copy stats table writes full precision.'
