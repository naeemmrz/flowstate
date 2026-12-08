"""Reference cases for packages/ui/src/views/charts/stats.ts, computed with scipy.

Covers the tests, confidence intervals, effect sizes, repeated measures, Friedman, Tukey, Dunnett
and averaged pairs. Needs numpy and scipy:  python scripts/stats_reference.py
Writes packages/ui/src/views/charts/stats.reference.json. scipy computes Dunnett's test by randomised
numerical integration, so its p values and intervals change in the fourth digit from run to run.
"""
import json
import pathlib

import numpy as np
from scipy import stats

OUT = pathlib.Path(__file__).resolve().parents[1] / "packages/ui/src/views/charts/stats.reference.json"
rng = np.random.default_rng(20260623)
cases = []


def rnd(n, mu, sd, dp=3):
    return [round(float(x), dp) for x in rng.normal(mu, sd, n)]


def add(kind, name, **kw):
    cases.append({"kind": kind, "name": name, **kw})


def hedges(a, b):
    a, b = np.asarray(a, float), np.asarray(b, float)
    dfp = len(a) + len(b) - 2
    sp = np.sqrt(((len(a) - 1) * a.var(ddof=1) + (len(b) - 1) * b.var(ddof=1)) / dfp)
    return float((a.mean() - b.mean()) / sp * (1 - 3 / (4 * dfp - 1)))


def hedges_paired(a, b):
    d = np.asarray(a, float) - np.asarray(b, float)
    df = len(d) - 1
    return float(d.mean() / d.std(ddof=1) * (1 - 3 / (4 * df - 1)))


def mw_ci(a, b):
    """95 % CI of the Hodges-Lehmann shift by inverting the exact Mann-Whitney test over shifts."""
    d = sorted(x - y for x in a for y in b)
    lo = hi = None
    for i in range(len(d) - 1):
        if d[i] == d[i + 1]:
            continue
        m = (d[i] + d[i + 1]) / 2
        if stats.mannwhitneyu([x - m for x in a], b, method="exact").pvalue > 0.05:
            lo = d[i] if lo is None else lo
            hi = d[i + 1]
    return [float(lo), float(hi)]


def wil_ci(a, b):
    """95 % CI of the Hodges-Lehmann estimate (Walsh averages) by inverting the exact signed-rank test."""
    d = np.asarray(a, float) - np.asarray(b, float)
    w = sorted((d[i] + d[j]) / 2 for i in range(len(d)) for j in range(i, len(d)))
    lo = hi = None
    for i in range(len(w) - 1):
        if w[i] == w[i + 1]:
            continue
        m = (w[i] + w[i + 1]) / 2
        if stats.wilcoxon(d - m, method="exact").pvalue > 0.05:
            lo = w[i] if lo is None else lo
            hi = w[i + 1]
    return [float(lo), float(hi)]


# Welch t
for i, (na, nb, ma, mb, sa, sb) in enumerate(
    [(5, 6, 10, 14, 2, 3), (3, 3, 1, 1.5, 0.4, 0.4), (12, 7, 50, 45, 8, 3), (4, 9, 0, 0, 1, 5)]
):
    a, b = rnd(na, ma, sa), rnd(nb, mb, sb)
    r = stats.ttest_ind(a, b, equal_var=False)
    ci = r.confidence_interval(0.95)
    add("welch", f"welch{i}", a=a, b=b, statistic=float(r.statistic), p=float(r.pvalue), df=float(r.df),
        diff=float(np.mean(a) - np.mean(b)), ci=[float(ci.low), float(ci.high)], effect=hedges(a, b))

# Mann-Whitney: exact (no ties, n <= 20), ties (normal), n > 20 (normal)
for i, (na, nb, d) in enumerate([(4, 5, 3), (8, 8, 0.5), (6, 11, 2), (15, 20, 1)]):
    a, b = rnd(na, 0, 1), rnd(nb, d, 1)
    r = stats.mannwhitneyu(a, b, method="exact", alternative="two-sided")
    dd = [x - y for x in a for y in b]
    add("mwu", f"mwu_exact{i}", a=a, b=b, statistic=float(r.statistic), p=float(r.pvalue),
        diff=float(np.median(dd)), ci=mw_ci(a, b), effect=float(2 * r.statistic / (len(a) * len(b)) - 1))
for i, (a, b) in enumerate(
    [([1, 2, 2, 3, 5, 5, 5], [2, 4, 5, 6, 7, 8]), ([0, 0, 0, 1, 1, 2], [1, 2, 2, 3, 3, 3, 4])]
):
    r = stats.mannwhitneyu(a, b, method="asymptotic", use_continuity=True, alternative="two-sided")
    add("mwu", f"mwu_ties{i}", a=a, b=b, statistic=float(r.statistic), p=float(r.pvalue))
a, b = rnd(25, 0, 1), rnd(23, 0.6, 1.4)
r = stats.mannwhitneyu(a, b, method="asymptotic", use_continuity=True, alternative="two-sided")
add("mwu", "mwu_large", a=a, b=b, statistic=float(r.statistic), p=float(r.pvalue))

# paired t
for i, (n, d) in enumerate([(5, 1.5), (8, 0.2), (3, 3)]):
    a = rnd(n, 10, 2)
    b = [round(x + d + float(rng.normal(0, 1)), 3) for x in a]
    r = stats.ttest_rel(a, b)
    ci = r.confidence_interval(0.95)
    add("pairedt", f"pairedt{i}", a=a, b=b, statistic=float(r.statistic), p=float(r.pvalue), df=n - 1,
        diff=float(np.mean(np.asarray(a) - np.asarray(b))), ci=[float(ci.low), float(ci.high)],
        effect=hedges_paired(a, b))

# Wilcoxon signed-rank: exact, then ties / zeros (normal)
for i, (n, d) in enumerate([(6, 2), (10, 0.3), (20, 1), (25, 0.5)]):
    a = rnd(n, 10, 2)
    b = [round(x + d + float(rng.normal(0, 1)), 3) for x in a]
    r = stats.wilcoxon(a, b, method="exact", alternative="two-sided")
    dd = np.asarray(a) - np.asarray(b)
    rk = stats.rankdata(np.abs(dd))
    tp, tm = float(rk[dd > 0].sum()), float(rk[dd < 0].sum())
    wal = [(dd[x] + dd[y]) / 2 for x in range(len(dd)) for y in range(x, len(dd))]
    add("wilcoxon", f"wilcoxon_exact{i}", a=a, b=b, statistic=float(r.statistic), p=float(r.pvalue),
        diff=float(np.median(wal)), ci=wil_ci(a, b), effect=(tp - tm) / (len(dd) * (len(dd) + 1) / 2))
a = [5, 6, 7, 8, 9, 10, 11, 12]
b = [6, 6, 9, 8, 12, 11, 14, 12]
r = stats.wilcoxon(a, b, method="approx", correction=True, alternative="two-sided", zero_method="wilcox")
add("wilcoxon", "wilcoxon_zeros", a=a, b=b, statistic=float(r.statistic), p=float(r.pvalue))
a = [1, 2, 3, 4, 5, 6, 7, 8, 9]
b = [2, 4, 4, 5, 8, 8, 9, 12, 10]
r = stats.wilcoxon(a, b, method="approx", correction=True, alternative="two-sided", zero_method="wilcox")
add("wilcoxon", "wilcoxon_ties", a=a, b=b, statistic=float(r.statistic), p=float(r.pvalue))
a, b = rnd(30, 10, 2), rnd(30, 10.8, 2)
r = stats.wilcoxon(a, b, method="approx", correction=True, alternative="two-sided", zero_method="wilcox")
add("wilcoxon", "wilcoxon_large", a=a, b=b, statistic=float(r.statistic), p=float(r.pvalue))

# ANOVA and Kruskal-Wallis
for i, ns in enumerate([(4, 5, 6), (3, 3, 3, 3), (8, 5, 6, 7)]):
    g = [rnd(n, m, 2) for n, m in zip(ns, [10, 12, 9, 15])]
    r = stats.f_oneway(*g)
    allv = np.concatenate(g)
    ssb = sum(len(x) * (np.mean(x) - allv.mean()) ** 2 for x in g)
    sst = float(((allv - allv.mean()) ** 2).sum())
    add("anova", f"anova{i}", groups=g, statistic=float(r.statistic), p=float(r.pvalue), effect=float(ssb / sst))
    r = stats.kruskal(*g)
    add("kruskal", f"kruskal{i}", groups=g, statistic=float(r.statistic), p=float(r.pvalue),
        effect=float(r.statistic / (len(allv) - 1)))
g = [[1, 2, 2, 3, 3], [3, 4, 4, 5, 6, 6], [5, 6, 7, 7, 8]]
r = stats.kruskal(*g)
add("kruskal", "kruskal_ties", groups=g, statistic=float(r.statistic), p=float(r.pvalue))

# multiplicity
for i, p in enumerate([[0.01, 0.04, 0.03, 0.2, 0.5], [0.001, 0.008, 0.039, 0.041, 0.042, 0.6], [0.5, 0.5, 0.01]]):
    bh = [float(x) for x in stats.false_discovery_control(p, method="bh")]
    m = len(p)
    order = np.argsort(p)
    holm = [0.0] * m
    run = 0.0
    for r_, k in enumerate(order):
        run = max(run, min(1.0, (m - r_) * p[k]))
        holm[int(k)] = run
    add("adjust", f"adjust{i}", p=p, bh=bh, holm=holm)

# --- repeated measures, Friedman, Tukey, Dunnett, averaged pairs ---------------------
def rm_case(name, n, k, shifts, sd_subject=3.0, sd_noise=1.0):
    subj = rng.normal(0, sd_subject, n)
    data = np.array([[round(float(10 + subj[i] + shifts[j] + rng.normal(0, sd_noise)), 3) for i in range(n)]
                     for j in range(k)])  # data[condition][subject]
    y = data.T  # subjects x conditions
    # F from nested linear models (independent of the sum-of-squares formulas in the code)
    yy = y.reshape(-1)
    subj_ix = np.repeat(np.arange(n), k)
    cond_ix = np.tile(np.arange(k), n)
    x0 = np.eye(n)[subj_ix]
    x1 = np.hstack([x0, np.eye(k)[cond_ix][:, 1:]])
    rss = lambda x: float(((yy - x @ np.linalg.lstsq(x, yy, rcond=None)[0]) ** 2).sum())
    r0, r1 = rss(x0), rss(x1)
    df1, df2 = k - 1, (k - 1) * (n - 1)
    f = ((r0 - r1) / df1) / (r1 / df2)
    # Greenhouse-Geisser epsilon from the eigenvalues of the double-centred covariance
    c = np.eye(k) - np.ones((k, k)) / k
    lam = np.linalg.eigvalsh(c @ np.cov(y.T) @ c)
    eps = float(lam.sum() ** 2 / ((k - 1) * (lam ** 2).sum())) if k > 2 else 1.0
    add("rmanova", name, data=data.tolist(), statistic=float(f), p_uncorrected=float(stats.f.sf(f, df1, df2)),
        epsilon=eps, p=float(stats.f.sf(f, df1 * eps, df2 * eps)), effect=float((r0 - r1) / r0))
    if k < 3:
        return
    fr = stats.friedmanchisquare(*data.tolist())
    add("friedman", name.replace("rm", "fr"), data=data.tolist(), statistic=float(fr.statistic),
        p=float(fr.pvalue), effect=float(fr.statistic / (n * (k - 1))))


rm_case("rm0", 6, 3, [0, 1.5, 3])
rm_case("rm1", 8, 4, [0, 0.5, 1, 4])
rm_case("rm2", 5, 2, [0, 2])
rm_case("rm3", 10, 3, [0, 0.2, 0.1], sd_noise=2)
add("friedman", "friedman_ties", data=[[1, 2, 3, 4, 5, 6], [2, 2, 4, 4, 6, 7], [3, 3, 3, 5, 7, 8]],
    statistic=float(stats.friedmanchisquare([1, 2, 3, 4, 5, 6], [2, 2, 4, 4, 6, 7], [3, 3, 3, 5, 7, 8]).statistic),
    p=float(stats.friedmanchisquare([1, 2, 3, 4, 5, 6], [2, 2, 4, 4, 6, 7], [3, 3, 3, 5, 7, 8]).pvalue),
    effect=float(stats.friedmanchisquare([1, 2, 3, 4, 5, 6], [2, 2, 4, 4, 6, 7], [3, 3, 3, 5, 7, 8]).statistic / (6 * 2)))

for i, ns in enumerate([(5, 5, 5), (4, 6, 5, 7), (3, 8, 4)]):
    g = [rnd(n, m, 2) for n, m in zip(ns, [10, 13, 11, 16])]
    t = stats.tukey_hsd(*g)
    k = len(g)
    tci = t.confidence_interval(0.95)
    add("tukey", f"tukey{i}", groups=g,
        pairs=[{"i": a, "j": b, "p": float(t.pvalue[a][b]), "statistic": float(t.statistic[a][b]),
                "ci": [float(tci.low[a][b]), float(tci.high[a][b])]}
               for a in range(k) for b in range(a + 1, k)])
for i, (nc, ns) in enumerate([(6, (6, 6)), (5, (7, 4, 6)), (4, (4, 4, 4, 4))]):
    ctl = rnd(nc, 10, 2)
    g = [rnd(n, m, 2) for n, m in zip(ns, [12, 10.5, 14, 9])]
    d = stats.dunnett(*g, control=ctl)
    dci = d.confidence_interval(0.95)  # group - control
    add("dunnett", f"dunnett{i}", control=ctl, groups=g,
        p=[float(x) for x in d.pvalue], statistic=[float(x) for x in d.statistic],
        ci=[[float(lo), float(hi)] for lo, hi in zip(dci.low, dci.high)])

# paired with replicates averaged per key (4 donors, 2-3 replicates each)
donors = ["D1", "D2", "D3", "D4"]
ga, gb, ka, kb = [], [], [], []
for dn in donors:
    base = float(rng.normal(20, 4))
    for _ in range(int(rng.integers(2, 4))):
        ga.append(round(base + float(rng.normal(0, 0.8)), 3)); ka.append(dn)
    for _ in range(int(rng.integers(2, 4))):
        gb.append(round(base + 3 + float(rng.normal(0, 0.8)), 3)); kb.append(dn)
ma = [float(np.mean([v for v, k in zip(ga, ka) if k == dn])) for dn in donors]
mb = [float(np.mean([v for v, k in zip(gb, kb) if k == dn])) for dn in donors]
r = stats.ttest_rel(ma, mb)
ci = r.confidence_interval(0.95)
w = stats.wilcoxon(ma, mb, method="exact")
add("pairedavg", "pairedavg0", a=ga, b=gb, keysA=ka, keysB=kb, statistic=float(r.statistic), p=float(r.pvalue),
    df=3, ci=[float(ci.low), float(ci.high)], wilcoxon_p=float(w.pvalue))

# --- Sidak, Shapiro-Wilk, two-way ANOVA (type II) -------------------------------------
for i, p in enumerate([[0.01, 0.04, 0.03, 0.2, 0.5], [0.001, 0.008, 0.039, 0.6], [0.5, 0.5, 0.01]]):
    m = len(p)
    add("sidak", f"sidak{i}", p=p, sidak=[float(-np.expm1(m * np.log1p(-x))) for x in p])

for i, (n, mu, sd, kind) in enumerate(
    [(3, 5, 1, "n"), (4, 5, 1, "n"), (7, 5, 2, "n"), (11, 5, 2, "n"), (12, 5, 2, "n"), (20, 5, 2, "n"),
     (30, 0, 1, "exp"), (15, 0, 1, "exp"), (8, 0, 1, "exp"), (60, 0, 1, "n"), (200, 0, 1, "exp")]
):
    x = rnd(n, mu, sd) if kind == "n" else [round(float(v), 3) for v in rng.exponential(2, n)]
    r = stats.shapiro(x)
    add("shapiro", f"shapiro{i}", a=x, statistic=float(r.statistic), p=float(r.pvalue))


def twoway(name, la, lb, reps, ea, eb, inter, sd=1.0):
    """Cells A (la levels) x B (lb levels), reps[(a, b)] observations (a callable or int)."""
    ya, yb, yy = [], [], []
    for a in range(la):
        for b in range(lb):
            n = reps(a, b) if callable(reps) else reps
            for _ in range(n):
                ya.append(a); yb.append(b)
                yy.append(round(float(10 + ea * a + eb * b + inter * (a == 1) * (b == 1) + rng.normal(0, sd)), 3))
    ya, yb, yv = np.array(ya), np.array(yb), np.array(yy)

    def dummies(f, lv):
        return np.eye(lv)[f][:, 1:]

    one = np.ones((len(yv), 1))
    A, B = dummies(ya, la), dummies(yb, lb)
    AB = np.hstack([A[:, [i]] * B[:, [j]] for i in range(la - 1) for j in range(lb - 1)])

    def rss(*cols):
        x = np.hstack(cols)
        beta = np.linalg.lstsq(x, yv, rcond=None)[0]
        return float(((yv - x @ beta) ** 2).sum()), int(np.linalg.matrix_rank(x))

    r_full, k_full = rss(one, A, B, AB)
    r_ab, k_ab = rss(one, A, B)
    r_a, k_a = rss(one, A)
    r_b, k_b = rss(one, B)
    n = len(yv)
    dfe = n - k_full
    mse = r_full / dfe
    out = {}
    for nm, ss, df in [("A", r_b - r_ab, k_ab - k_b), ("B", r_a - r_ab, k_ab - k_a), ("AB", r_ab - r_full, k_full - k_ab)]:
        f = (ss / df) / mse
        out[nm] = {"ss": float(ss), "df": df, "f": float(f), "p": float(stats.f.sf(f, df, dfe)),
                   "partial_eta": float(ss / (ss + r_full))}
    add("twoway", name, a=ya.tolist(), b=yb.tolist(), y=yv.tolist(), dfe=dfe, sse=float(r_full), terms=out)


twoway("twoway0", 2, 2, 4, 1.5, 2.0, 0.0)
twoway("twoway1", 3, 2, 3, 1.0, 0.0, 3.0)
twoway("twoway2", 2, 3, lambda a, b: 2 + (a + b) % 3, 0.5, 1.0, 1.5)  # unbalanced
twoway("twoway3", 3, 3, 4, 0.0, 0.0, 0.0, sd=2.0)

OUT.write_text(json.dumps(cases, indent=1) + "\n")
print(len(cases), "cases ->", OUT)
