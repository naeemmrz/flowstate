#!/usr/bin/env bash
# Fetch the public data sets used by the tutorials into demo/datasets/ (needs internet). Idempotent.
#
#   facs_ics/      8-colour intracellular cytokine staining, 3 FCS files + FlowJo workspace
#                  (FlowKit test data, https://github.com/whitews/FlowKit, BSD-3-Clause)
#   cytof_bcrxl/   Bodenmiller et al. 2012 BCR-XL stimulation, 16 CyTOF FCS files
#                  (HDCytoData on Bioconductor ExperimentHub, EH2255; exported to FCS with R/flowCore)
#
# The same files are attached to each release as flowstate-demo-data.zip.
# The CyTOF export needs R with flowCore (Bioconductor). Without it the script stops after the
# download and prints the command to run where R is available.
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

echo "CyTOF: Bodenmiller BCR-XL (HDCytoData, ExperimentHub EH2255)"
get https://experimenthub.bioconductor.org/fetch/2255 "$OUT/_src/Bodenmiller_BCR_XL_flowSet.rda"

cat >"$OUT/_src/export_bcrxl.R" <<'EOF'
# Writes one FCS file per sample with Condition and Patient keywords; drops HDCytoData's
# bookkeeping columns (group_id, patient_id, sample_id, population_id).
suppressPackageStartupMessages(library(flowCore))
e <- new.env(); load("_src/Bodenmiller_BCR_XL_flowSet.rda", envir = e)
fs <- get(ls(e)[1], envir = e)
drop <- c("group_id", "patient_id", "sample_id", "population_id")
for (i in seq_along(fs)) {
  nm <- sampleNames(fs)[i]
  ff <- fs[[i]]
  ff <- ff[, setdiff(colnames(ff), drop)]
  m <- regmatches(nm, regexec("patient(\\d)_(BCR-XL|Reference)", nm))[[1]]
  keyword(ff) <- list(Condition = m[3], Patient = paste0("P", m[2]),
                      `$CYT` = "CyTOF", `$FIL` = nm, `$SRC` = "Bodenmiller et al. 2012 (HDCytoData)")
  write.FCS(ff, file.path("cytof_bcrxl", nm))
}
cat("wrote", length(fs), "FCS files\n")
EOF

if [ "$(ls "$OUT/cytof_bcrxl"/*.fcs 2>/dev/null | wc -l)" -ge 16 ]; then
  echo "  cytof_bcrxl already exported"
elif command -v Rscript >/dev/null && Rscript -e 'quit(status = !requireNamespace("flowCore", quietly = TRUE))'; then
  (cd "$OUT" && Rscript _src/export_bcrxl.R)
else
  echo "  R with flowCore not found. Export the CyTOF files where it is available:"
  echo "    cd $OUT && Rscript _src/export_bcrxl.R"
  echo "  (needs R with Bioconductor)"
fi
echo "done: $OUT"
