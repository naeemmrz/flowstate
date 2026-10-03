# Fixtures

`fcs/small/` and `wsp/` are committed (each file < 5 MB). `fcs/large/` is fetched by
`scripts/fetch-fixtures.sh` and gitignored. `golden/` holds reference outputs produced once by
flowCore/CytoML (R) and FlowKit (Python) via `scripts/gen-golden.*`; regenerate only when a
reference library version changes and record the versions in `golden/VERSIONS.md`.

| Fixture | Source | Exercises |
|---|---|---|
| flowCore `extdata` | github.com/RGLab/flowCore | FCS 2.0/3.0, I/F/D types, `$PnE` |
| CytoML `extdata` (`.wsp`, GatingML, Cytobank) | github.com/RGLab/CytoML | `.wsp` v9/v10, GatingML, Cytobank |
| flowWorkspaceData | Bioconductor | large FlowJo workspace with expected counts |
| FlowKit `tests/data` (incl. ISAC GatingML 2.0 compliance suite) | github.com/whitews/FlowKit | GatingML numerics and gate semantics |
| fcsparser / flowio test data | GitHub | odd `$BYTEORD`, Accuri, Cytek |
| FR-FCM-ZZPH, FR-FCM-ZZZU (Levine 32-dim), FR-FCM-ZZPY (Samusik), FR-FCM-ZZ36 | flowrepository.org | clustering benchmarks, CyTOF, CFSE |
| FlowCAP I/II | flowrepository.org | auto-gating truth |
| FlowJo demo workspaces | flowjo.com | `.wsp` v10/11 incl. layouts/tables |
| CATALYST `raw_data` | Bioconductor | bead normalisation, debarcoding |
| PeacoQC / flowAI example data | Bioconductor | QC |
