#!/usr/bin/env bash
# Fetch the public data sets used by the tutorials into demo/datasets/ (needs internet). Idempotent.
#
#   facs_ics/      8-colour intracellular cytokine staining, 3 FCS files + FlowJo workspace
#                  (FlowKit test data, https://github.com/whitews/FlowKit, BSD-3-Clause)
#   cytof_bcrxl/   Bodenmiller et al. 2012 BCR-XL stimulation, 16 CyTOF FCS files
#                  (the original FCS files of Nowicka et al. 2017, as published by the authors)
#
# The same files are attached to each release as flowstate-demo-data.zip.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="$HERE/demo/datasets"
mkdir -p "$OUT/facs_ics" "$OUT/cytof_bcrxl" "$OUT/_src"
get() { # url dest
  if [ ! -s "$2" ]; then
    echo "  fetching $(basename "$2")"
    curl -LsSf --retry 3 -o "$2.part" "$1" && mv "$2.part" "$2"
  fi
}

echo "FACS: 8-colour ICS (FlowKit)"
FK=https://raw.githubusercontent.com/whitews/FlowKit/master/data/8_color_data_set
for f in 101_DEN084Y5_15_E01_008_clean.fcs 101_DEN084Y5_15_E03_009_clean.fcs \
  101_DEN084Y5_15_E05_010_clean.fcs; do
  get "$FK/fcs_files/$f" "$OUT/facs_ics/$f"
done
get "$FK/8_color_ICS.wsp" "$OUT/facs_ics/8_color_ICS.wsp"
get "$FK/den_comp.csv" "$OUT/facs_ics/den_comp.csv"

echo "CyTOF: Bodenmiller BCR-XL (the original FCS files of the CyTOF workflow)"
# The authors' download page is offline; the Internet Archive keeps a copy.
WB=https://web.archive.org/web/2023id_/http://imlspenticton.uzh.ch/robinson_lab/cytofWorkflow
get "$WB/PBMC8_fcs_files.zip" "$OUT/_src/PBMC8_fcs_files.zip"
get "$WB/PBMC8_metadata.xlsx" "$OUT/_src/PBMC8_metadata.xlsx"
if [ "$(ls "$OUT/cytof_bcrxl"/*.fcs 2>/dev/null | wc -l)" -lt 16 ]; then
  unzip -oq "$OUT/_src/PBMC8_fcs_files.zip" -d "$OUT/cytof_bcrxl"
fi
echo "done: $OUT"
