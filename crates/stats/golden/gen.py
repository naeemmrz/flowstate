"""Regenerate crates/stats/tests/golden.json with numpy (run inside `source env.sh`)."""
import json, numpy as np
rng = np.random.default_rng(7)
n = 1500
x = np.concatenate([rng.normal(2000, 600, 700), rng.lognormal(7, 1, 600), rng.normal(0, 80, 200)]).astype(np.float32)
y = (0.5 * x + rng.normal(0, 400, n)).astype(np.float32)
mask = rng.random(n) < 0.6
words = [0] * ((n + 63) // 64)
for i, m in enumerate(mask):
    if m:
        words[i // 64] |= 1 << (i % 64)
def stats(v):
    v = v.astype(np.float64); pos = v[v > 0]
    p = lambda q: float(np.percentile(v, q))
    return dict(count=len(v), mean=float(v.mean()), sd=float(v.std(ddof=1)), cv=float(100 * v.std(ddof=1) / abs(v.mean())),
                median=p(50), geomean=float(np.exp(np.log(pos).mean())), min=float(v.min()), max=float(v.max()),
                p5=p(5), p10=p(10), p25=p(25), p75=p(75), p90=p(90), p95=p(95), p99=p(99),
                rcv=float(100 * 0.5 * (p(84.13447460685429) - p(15.865525393145708)) / abs(p(50))))
xr, yr = [-500.0, 6000.0], [-1000.0, 4000.0]
h1 = np.histogram(x, bins=40, range=xr)[0]
h1m = np.histogram(x[mask], bins=40, range=xr)[0]
h2 = np.histogram2d(x, y, bins=[30, 20], range=[xr, yr])[0].T.reshape(-1)   # [iy*nx+ix]
h2m = np.histogram2d(x[mask], y[mask], bins=[30, 20], range=[xr, yr])[0].T.reshape(-1)
json.dump(dict(x=x.tolist(), y=y.tolist(), words=[str(w) for w in words], xr=xr, yr=yr,
               stats_all=stats(x), stats_mask=stats(x[mask]),
               hist1d=h1.tolist(), hist1d_mask=h1m.tolist(), hist2d=h2.tolist(), hist2d_mask=h2m.tolist()),
          open("crates/stats/tests/golden.json", "w"))
print("ok")
