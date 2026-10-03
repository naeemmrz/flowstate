#!/usr/bin/env bash
# Fetch public test fixtures into fixtures/ (login node: needs internet). Idempotent.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SMALL="$HERE/fixtures/fcs/small" LARGE="$HERE/fixtures/fcs/large" WSP="$HERE/fixtures/wsp"
mkdir -p "$SMALL" "$LARGE" "$WSP"
get() { # url dest
  if [ ! -s "$2" ]; then echo "  fetching $(basename "$2")"; curl -LsSf --retry 3 -o "$2" "$1"; fi
}
RAW_FC=https://raw.githubusercontent.com/RGLab/flowCore/master/inst/extdata
echo "flowCore extdata (small, committed)"
for f in 0877408774.B08 0877408774.E07 Blank.FCS fcs3-data-type-D.fcs; do
  get "$RAW_FC/$f" "$SMALL/flowCore_$f"
done
RAW_FK=https://raw.githubusercontent.com/whitews/FlowKit/master/data
echo "FlowKit test data (small, committed)"
get "$RAW_FK/8_color_data_set/fcs_files/101_DEN084Y5_15_E01_008_clean.fcs" "$SMALL/flowkit_8color_101.fcs" || true
get "$RAW_FK/8_color_data_set/8_color_ICS.wsp" "$WSP/flowkit_8_color_ICS.wsp" || true
echo "done. Large datasets (FlowRepository) are downloaded on demand by scripts/fetch-flowrepository.sh (M1)."
