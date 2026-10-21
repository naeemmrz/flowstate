"""Synthetic FCS 3.1 files for stress and realism tests.

usage: python make_big_fcs.py OUT.fcs N_EVENTS N_FLUOR [seed]

Scatter (FSC-A/H/W, SSC-A/H/W), Time, N_FLUOR fluorescence channels with marker names,
a $SPILLOVER keyword, several populations, doublets and a flow-rate dip.
"""

import struct
import sys

import numpy as np

out, n, nf = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
seed = int(sys.argv[4]) if len(sys.argv) > 4 else 7
rng = np.random.default_rng(seed)

markers = [
    "CD3", "CD4", "CD8", "CD19", "CD14", "CD16", "CD56", "CD45RA", "CCR7", "CD25",
    "CD127", "FOXP3", "PD-1", "HLA-DR", "CD38", "Ki67", "CD27", "IgD", "CD45", "Live",
    "CD11c", "CD123", "CD57", "KLRG1", "TIGIT", "LAG3", "TIM3", "CD69", "CD103", "CD161",
    "CD39", "CD73", "CXCR5", "CXCR3", "CCR6", "CCR4", "CD95", "CD28", "CD57b", "IL7R",
]
dyes = [
    "BUV395", "BUV496", "BUV563", "BUV661", "BUV737", "BUV805", "BV421", "BV480", "BV510", "BV570",
    "BV605", "BV650", "BV711", "BV750", "BV786", "FITC", "BB515", "PerCP-Cy5.5", "PE", "PE-CF594",
    "PE-Cy5", "PE-Cy7", "APC", "AF647", "AF700", "APC-Cy7", "APC-Fire810", "BB700", "PE-Fire700", "BV421b",
    "FITC-b", "PE-b", "APC-b", "BUV395b", "BV605b", "BV786b", "PE-Cy7b", "APC-Cy7b", "AF700b", "BV711b",
]
nf = min(nf, len(markers))
names = ["FSC-A", "FSC-H", "FSC-W", "SSC-A", "SSC-H", "SSC-W"] + [f"{dyes[i]}-A" for i in range(nf)] + ["Time"]
stains = ["", "", "", "", "", ""] + [markers[i] for i in range(nf)] + [""]

# Populations: (fraction, fsc, ssc, set of hi markers)
pops = [
    (0.30, 95e3, 45e3, {0, 1, 8, 18, 19}),      # CD4 T
    (0.15, 95e3, 45e3, {0, 2, 7, 18, 19}),      # CD8 T
    (0.10, 100e3, 50e3, {3, 17, 18, 19}),       # B
    (0.12, 125e3, 95e3, {4, 13, 18, 19}),       # monocytes
    (0.08, 90e3, 40e3, {5, 6, 18, 19}),         # NK
    (0.05, 100e3, 45e3, {0, 1, 9, 11, 18, 19}), # Treg
    (0.12, 160e3, 150e3, {18}),                 # granulocytes
    (0.08, 55e3, 25e3, set()),                  # debris / dead
]
fr = np.array([p[0] for p in pops])
fr /= fr.sum()
counts = (fr * n).astype(int)
counts[-1] += n - counts.sum()

cols = []
for (_, fsc, ssc, hi), k in zip(pops, counts):
    fa = rng.normal(fsc, 9e3, k)
    sa = rng.normal(ssc, 7e3, k)
    fh = fa * rng.normal(0.95, 0.03, k)
    sh = sa * rng.normal(0.95, 0.03, k)
    fw = rng.normal(70e3, 4e3, k)
    sw = rng.normal(70e3, 4e3, k)
    fl = 10 ** (rng.normal(1.6, 0.35, (k, nf)))
    for i in hi:
        if i < nf:
            fl[:, i] = 10 ** rng.normal(3.9, 0.3, k)
    cols.append(np.c_[fa, fh, fw, sa, sh, sw, fl])
X = np.vstack(cols)
rng.shuffle(X)
# doublets: 4% of events get double FSC-A and FSC-W
d = rng.random(n) < 0.04
X[d, 0] *= 1.9
X[d, 2] *= 1.8
# spillover: mix 2-8% between neighbouring dyes
S = np.eye(nf)
for i in range(nf):
    for j in (i - 1, i + 1):
        if 0 <= j < nf:
            S[i, j] = rng.uniform(0.02, 0.08)
X[:, 6 : 6 + nf] = X[:, 6 : 6 + nf] @ S
X[:, 6 : 6 + nf] += rng.normal(0, 25, (n, nf))
# time: 1000 ticks/s, 10 min, with a dip at 60-70%
# draw exactly n times from the dip-thinned density (rate x0.2 in the dip), sorted so Time is monotonic
t = np.empty(0)
while t.size < n:
    c = rng.uniform(0, 600, 2 * n)
    dip = (c > 360) & (c < 420)
    t = np.r_[t, c[~dip | (rng.random(c.size) < 0.2)]]
t = np.sort(t[:n])
X = np.c_[X, t * 100]
X[:, :6] = np.clip(X[:, :6], 0, 262143)
X = X.astype("<f4")

npar = X.shape[1]
kw = {
    "$BEGINANALYSIS": "0", "$ENDANALYSIS": "0", "$BEGINSTEXT": "0", "$ENDSTEXT": "0",
    "$BYTEORD": "1,2,3,4", "$DATATYPE": "F", "$MODE": "L", "$NEXTDATA": "0",
    "$PAR": str(npar), "$TOT": str(n), "$CYT": "Synthetic Fortessa", "$FIL": out.split("/")[-1],
    "$TIMESTEP": "0.01", "$DATE": "20-OCT-2026", "$BTIM": "10:00:00", "$ETIM": "10:10:00",
    "TUBE NAME": "PBMC_stim", "EXPERIMENT NAME": "beta",
}
for i, (nm, st) in enumerate(zip(names, stains), 1):
    kw[f"$P{i}N"] = nm
    if st:
        kw[f"$P{i}S"] = st
    kw[f"$P{i}B"] = "32"
    kw[f"$P{i}E"] = "0,0"
    kw[f"$P{i}R"] = "262144"
spill = [str(nf)] + names[6 : 6 + nf] + [f"{v:.5f}" for v in S.flatten()]
kw["$SPILLOVER"] = ",".join(spill)


def text(b, e):
    k = dict(kw, **{"$BEGINDATA": str(b), "$ENDDATA": str(e)})
    return "/" + "/".join(f"{a}/{v}" for a, v in k.items()) + "/"


data = X.tobytes()
b = 256
for _ in range(3):
    t_ = text(str(b).rjust(12), str(b + len(data) - 1).rjust(12)).encode()
    b = 58 + len(t_)
t_ = text(str(b).rjust(12), str(b + len(data) - 1).rjust(12)).encode()
# Offsets > 99,999,999 don't fit the 8-char HEADER fields: write zeros there (FCS 3.1 rule).
hb, he = (b, b + len(data) - 1) if b + len(data) < 10**8 else (0, 0)
hdr = ("FCS3.1    " + f"{58:>8}{57 + len(t_):>8}{hb:>8}{he:>8}{0:>8}{0:>8}").encode()
with open(out, "wb") as f:
    f.write(hdr + t_ + data)
print(out, n, "events", npar, "params", len(hdr) + len(t_) + len(data), "bytes")
