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

## Committed small FCS fixtures (`fcs/small/`)

| File | Source | Licence | Exercises |
|---|---|---|---|
| `variable_int_example.fcs` | whitews/FlowIO `data/fcs_files` | BSD-3-Clause | FCS 3.0, integer channels, `$PnE` log, `$PnG` gain (also on Time), 26 params, 2 events |
| `data_start_offset_discrepancy_example.fcs` | whitews/FlowIO `data/fcs_files` | BSD-3-Clause | HEADER vs `$BEGINDATA` mismatch |
| `cyflow_cube_8.fcs` | eyurtsev/fcsparser tests | MIT | FCS 3.0, 16-bit integers, little endian |
| `fortessa_fcs30.fcs` | eyurtsev/fcsparser tests (`FCS_3.0_Fortessa_PBS_Specimen_001_A1_A01.fcs`) | MIT | FCS 3.0 floats, big endian, `$SPILL` |
| `miltenyi_fcs20.fcs` | eyurtsev/fcsparser tests (`EY_2013-07-19_PBS_FCS_2.0_Custom_Without_Add_Well_A1.001.fcs`) | MIT | FCS 2.0 floats, no `$BEGINDATA` in TEXT |
| `facscalibur_hts.fcs` | eyurtsev/fcsparser tests (`Sample_Well_A02.fcs`) | MIT | FCS 2.0 10-bit data in 16-bit words, big endian, `$PnE` 4,0 log decode |
| `test_comp_example.fcs` | whitews/FlowKit `data/` | BSD-3-Clause | FCS 3.0 floats, 14x14 `SPILL`, NUL-padded TEXT |

`golden/fcs/*.f32` hold the first 1000 decoded events (column-major float32) per file plus `*.comp.f32`
reference compensation; regenerate with `.tools/conda/bin/python scripts/gen-golden-fcs.py` (flowio 1.4.0, numpy).
Rust tests (`crates/fcs/tests/read.rs`, `crates/compensation/tests/fixtures.rs`) compare bit-exactly (log channels within 1e-6 relative).

## Committed FlowJo / Gating-ML fixtures (`wsp/`)

All from whitews/FlowKit `data/` (BSD-3-Clause, Copyright 2018 Scott White). They reference FCS files that are
not committed (paths like `file:/V:/flowkit/...`); the importer never opens them.

| File | FlowKit path | Exercises |
|---|---|---|
| `8_color_ICS.wsp`, `8_color_ICS_simple.wsp` | `8_color_data_set/` | v10.6, 3 samples, 2 groups, 8x8 acquisition matrix, logicle, `Comp-` dims, polygons/rects, FlowJo counts |
| `8_color_ICS_boolean_gate_testing.wsp` | `8_color_data_set/` | AndNode / OrNode / NotNode with path dependents |
| `8_color_ICS_with_ellipse.wsp` | `8_color_data_set/` | `EllipsoidGate` (foci + edge) on compensated logicle axes |
| `reused_quad_gate_with_child.wsp` | `8_color_data_set/` | quadrant rects, tailored (`owningGroup=""`) gates, child of a quadrant |
| `simple_diamond_example_quad_gate.wsp` | `simple_diamond_example/` | four open-ended quadrant rects on linear axes with exact counts |
| `test_data_diamond_biex_rect.wsp`, `test_data_diamond_asinh_rect.wsp` | `simple_diamond_example/` | `biex` (length 256) and `fasinh` transforms |
| `simple_poly_and_rect.wsp`, `single_ellipse_51_events.wsp` | `simple_line_example/` | linear polygon/rect, two groups, small ellipse |
| `gml/*.xml` (13 files) | `gate_ref/gml/` and `8_color_data_set/8_color_ICS.xml` | ISAC Gating-ML 2.0 compliance gates: all kinds, spectrum matrix, transformations, complements, parents, ratio/hyperlog (skipped) |

| `data_set_simple_line_100.fcs`, `test_data_diamond_01.fcs` | whitews/FlowKit `data/simple_line_example`, `data/simple_diamond_example` (BSD-3-Clause) | FCS files referenced by the FlowJo workspaces in `wsp/`; used by the e2e FlowJo-parity check |

## Malformed files for the e2e robustness checks

`fcs/broken/` holds synthetic FCS files (seeded lognormal values, 5,000 events, 8 channels) that
are broken on purpose: a `$PAR` that disagrees with the data, an implausible `$PAR`, a file cut in
its DATA segment, a file that is only a HEADER, a non-numeric `$PAR`, and NaN/infinite values.

`projects/demo_pbmc.project.json` is the `project.json` of a saved project holding
`demo/demo_pbmc.fcs` and one rectangle gate. `packages/e2e/tests/brokenProjects.ts` zips it with
that FCS file and damages the result: cut short, invalid JSON, no schema version, a newer schema,
unreadable samples or gates.
