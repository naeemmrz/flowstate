"""Dump the first 1000 decoded events of every small FCS fixture using flowio (preprocess=True),
cross-checked against fcsparser. Output: fixtures/golden/fcs/<name>.f32 (column-major float32) + manifest.json.
Run with the project conda env: .tools/conda/bin/python scripts/gen-golden-fcs.py"""
import glob, json, os, warnings
import numpy as np, flowio, fcsparser

warnings.simplefilter("ignore")
root = os.path.join(os.path.dirname(__file__), "..", "fixtures")
out = os.path.join(root, "golden", "fcs")
manifest = {"flowio": flowio.__version__ if hasattr(flowio, "__version__") else "unknown", "fcsparser": fcsparser.__version__, "files": {}}
N = 1000
for path in sorted(glob.glob(os.path.join(root, "fcs", "small", "*.fcs"))):
    name = os.path.basename(path)
    try:
        d = flowio.FlowData(path, ignore_offset_error=True)
    except Exception as e:
        print("skip", name, e)
        continue
    # flowio preprocess minus time scaling ($TIMESTEP is a display concern, not part of decoding)
    arr = d.as_array(preprocess=False)
    time_idx = d.time_index
    for chan_num, c in d.channels.items():
        i = chan_num - 1
        dec, log0 = c["pne"]
        if dec > 0:
            arr[:, i] = (10 ** (dec * arr[:, i] / c["pnr"])) * log0
        if c["png"] not in (0, 1.0):
            assert dec == 0, "gain+log combination: reader applies log only"
            arr[:, i] = arr[:, i] / c["png"]
    n = min(N, arr.shape[0])
    first = arr[:n].astype(np.float32)
    try:
        meta, df = fcsparser.parse(path, channel_naming="$PnN", reformat_meta=False)
        plain = [i for i, c in d.channels.items() if c["pne"][0] == 0 and c["png"] in (0, 1.0)]
        ok = all(np.array_equal(df.iloc[:n, i - 1].to_numpy(dtype=np.float64), arr[:n, i - 1]) for i in plain)
        print(name, "tot", arr.shape[0], "fcsparser agrees on plain channels:", ok)
    except Exception as e:
        print(name, "tot", arr.shape[0], "(fcsparser unavailable:", str(e)[:50] + ")")
    first.T.tofile(os.path.join(out, name + ".f32"))
    manifest["files"][name] = {"total": int(arr.shape[0]), "n": int(n), "par": int(arr.shape[1]), "time_index": None if time_idx is None else int(time_idx)}
json.dump(manifest, open(os.path.join(out, "manifest.json"), "w"), indent=1)

# compensation golden: obs @ inv(S) (numpy) for fixtures carrying a spillover keyword
for name in ("test_comp_example.fcs", "fortessa_fcs30.fcs"):
    d = flowio.FlowData(os.path.join(root, "fcs", "small", name), ignore_offset_error=True)
    parts = [p.strip() for p in d.text["spill"].split(",")]
    n = int(parts[0]); dets = parts[1:1 + n]; S = np.array([float(x) for x in parts[1 + n:]]).reshape(n, n)
    raw = d.as_array(preprocess=False)
    order = [d.channels[k]["pnn"] for k in sorted(d.channels)]
    idx = [order.index(x) for x in dets]
    comp = raw[:1000][:, idx] @ np.linalg.inv(S)
    comp.astype(np.float32).T.tofile(os.path.join(out, name + ".comp.f32"))
    print(name, "comp golden", dets[:3], "...", n, "detectors")
