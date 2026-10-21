"""A second run of demo_pbmc.fcs on another panel: other detectors, stain names with fluorochromes,
scatter at a higher voltage (x1.25) and CD3 on a brighter dye (x1.8). Tests gating presets."""
import sys
import numpy as np

src = open(sys.argv[1], "rb").read()
t0, t1, d0, d1 = (int(src[i:i + 8]) for i in (10, 18, 26, 34))
text = src[t0:t1 + 1].decode()
sep = text[0]
parts = text[1:].rstrip(sep).split(sep)
kw = dict(zip(parts[0::2], parts[1::2]))
n, p = int(kw["$TOT"]), int(kw["$PAR"])
X = np.frombuffer(src[d0:d1 + 1], dtype="<f4").reshape(n, p).copy()
X[:, 0:2] *= 1.25
X[:, 2] *= 1.8
X[:, 0:2] = np.clip(X[:, 0:2], 0, 262143)
names = ["FSC-A", "SSC-A", "BUV395-A", "BV605-A", "APC-A", "PE-A", "FITC-A", "BV510-A"]
stains = ["", "", "CD3 BUV395", "CD4 BV605", "CD8 APC", "CD19 PE", "CD14 FITC", "Zombie Aqua"]
for i, (nm, st) in enumerate(zip(names, stains), 1):
    kw[f"$P{i}N"] = nm
    if st:
        kw[f"$P{i}S"] = st
    else:
        kw.pop(f"$P{i}S", None)
kw["$FIL"] = "demo_pbmc_panel2.fcs"
data = X.tobytes()


def text_for(b):
    k = dict(kw, **{"$BEGINDATA": str(b).rjust(10), "$ENDDATA": str(b + len(data) - 1).rjust(10)})
    return ("/" + "/".join(f"{a}/{v}" for a, v in k.items()) + "/").encode()


b = 58 + len(text_for(0))
t = text_for(b)
hdr = ("FCS3.1    " + f"{58:>8}{57 + len(t):>8}{b:>8}{b + len(data) - 1:>8}{0:>8}{0:>8}").encode()
open(sys.argv[2], "wb").write(hdr + t + data)
