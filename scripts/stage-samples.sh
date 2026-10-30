#!/usr/bin/env bash
# Copy the tutorial data into apps/web/public/samples/ so "Try with sample data" can load it
# (conventional_facs and cytof groups) in the web app and the desktop installer. Idempotent.
# Fetches the data first when demo/datasets/ is empty (needs internet). Without the staged files
# the button falls back to the three small test files that are checked in.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC="$HERE/demo/datasets"
DST="$HERE/apps/web/public/samples"
if [ "$(ls "$SRC/facs_ics"/*.fcs "$SRC/cytof_bcrxl"/*.fcs 2>/dev/null | wc -l)" -lt 19 ]; then
  "$HERE/scripts/fetch-demo-data.sh"
fi
rm -rf "$DST/conventional_facs" "$DST/cytof"
mkdir -p "$DST/conventional_facs" "$DST/cytof"
cp "$SRC"/facs_ics/*.fcs "$DST/conventional_facs/"
cp "$SRC"/cytof_bcrxl/*.fcs "$DST/cytof/"
python3 - "$DST" <<'PY'
import json, os, re, sys
dst = sys.argv[1]
groups = []
for name in ("conventional_facs", "cytof"):
    files = []
    for f in sorted(os.listdir(os.path.join(dst, name))):
        if not f.endswith(".fcs"):
            continue
        e = {"name": f}
        m = re.search(r"patient(\d+)_(BCR-XL|Reference)", f)
        if m:
            e["tags"] = {"Patient": "P" + m.group(1), "Condition": m.group(2)}
        files.append(e)
    groups.append({"name": name, "dir": name, "files": files})
json.dump({"groups": groups}, open(os.path.join(dst, "tutorials.json"), "w"), indent=1)
print("staged", sum(len(g["files"]) for g in groups), "files in", dst)
PY
