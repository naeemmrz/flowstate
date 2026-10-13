"""Regenerate crates/transform/tests/golden.json (run inside `source env.sh`).
logicle: flowutils (C port of Parks' reference). biex: flowkit's port of cytolib/TreeStar tables
(without cytolib's integer-truncation quirks) + scipy natural spline, used as a loose cross-check."""
import json, numpy as np
from scipy.interpolate import CubicSpline
from flowutils.transforms import logicle, logicle_inverse
from flowkit._models.transforms._wsp_transforms import generate_biex_lut

vals = np.concatenate([[-5000, -1000, -300, -100, -30, -10, -3, -1, 0, 1, 3, 10, 30, 100, 300, 1000, 3000, 10000, 30000, 100000, 262144],
                       np.linspace(-2000, 2000, 41), np.geomspace(1, 262144, 60), -np.geomspace(1, 5000, 20)])
out = {"logicle": [], "biex": []}
for (t, w, m, a) in [(262144, .5, 4.5, 0), (262144, 1.0, 4.5, 0), (262144, .2, 4.5, .5), (10000, .5, 4.0, 0), (1e6, 1.0, 5.0, 0), (262144, 0.05, 4.5, 0)]:
    d = vals.reshape(-1, 1).astype(float)
    s = logicle(d.copy(), [0], t=t, m=m, w=w, a=a)[:, 0]
    inv = logicle_inverse(s.reshape(-1, 1).copy(), [0], t=t, m=m, w=w, a=a)[:, 0]
    out["logicle"].append({"t": t, "w": w, "m": m, "a": a, "x": vals.tolist(), "scale": s.tolist(), "inv": inv.tolist()})
for (length, pos, neg, width, mx) in [(4096, 4.41854, 0.0, -10, 262144.0), (256, 4.41854, 0.0, -10, 262144.0), (4096, 4.5, 0.0, -100, 262144.0), (4096, 4.5, 1.0, -30, 262144.0), (256, 4.0, 0.5, -1000, 1e6)]:
    x, y = generate_biex_lut(channel_range=length, pos=pos, neg=neg, width_basis=width, max_value=mx)
    cs = CubicSpline(x, y, bc_type="natural")
    probe = np.concatenate([[-2000, -500, -100, -10, 0, 10, 100, 500, 2000, 10000, 100000, mx], np.geomspace(1, mx, 20)])
    out["biex"].append({"length": length, "positive": pos, "negative": neg, "width": width, "max_range": mx,
                        "table": x.tolist(), "probe": probe.tolist(), "scale_spline": (cs(probe) / length).tolist()})
json.dump(out, open("crates/transform/tests/golden.json", "w"))
print("ok", len(out["logicle"]), len(out["biex"]))
