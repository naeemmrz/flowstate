# CyTOF tools (`crates/cytof`)

All routines are deterministic (no RNG, no threads) and take `&[f32]` columns or an `EventFrame`.
Provenance and where behaviour differs from the reference implementations:

## Bead normalisation (`normalize_beads`)
Finck et al. 2013 (*Cytometry A* 83:483); behaviour follows CATALYST `normCytof`.
- **Identification:** events whose *minimum* bead-channel `asinh(x/5)` exceeds a cutoff (Otsu, or `bead_cutoff`), then an iterative Mahalanobis filter (chi-square 99.9% quantile, bead-channel space). CATALYST instead debarcodes with an all-positive key; the result is the same cluster, the selection path differs.
- **Doublets:** a bead (or a candidate rejected by the Mahalanobis filter) whose total signal exceeds `doublet_ratio` (1.5) times the smoothed local expectation is a bead-bead doublet. Candidates rejected but not above that ratio stay cells.
- **Smoothing:** running median over `window` beads (default 500, window clamped at the array ends so it never shrinks). File order is acquisition order.
- **Slope:** least-squares multiplier of the baseline (default: median of smoothed bead intensities per channel) per bead; linear interpolation in event index, constant beyond the first/last bead. Channels are divided by the slope. CATALYST uses `Time` for interpolation; event index is equivalent for monotone time.
- **Not implemented:** CATALYST's trimming of extreme slopes; per-channel (rather than shared) slopes.

## Debarcoding (`debarcode`)
Zunder et al. 2015 (*Nat Protoc* 10:316); CATALYST `assignPrelim`/`applyCutoffs`.
- Per-event min-max normalisation of the barcode channels; separation = `min(positives) - max(negatives)`; best barcode by separation. m-of-n keys use a top-m bitmask lookup (O(c log c) per event, needed for 20-choose-6 = 38 760 barcodes); other keys scan all barcodes.
- **Cutoffs:** separation cutoff defaults to the emptiest region left of the main mode of the separation histogram, clamped to [0.05, 0.5] (0.1 when the histogram is unimodal near zero). Squared Mahalanobis cutoff defaults to the 99.9% chi-square quantile for the number of positive channels (Wilson-Hilferty, within ~1%); CATALYST uses a fixed 30.
- The Mahalanobis population is the events assigned to the barcode with separation above the cutoff; barcodes with at most `positives + 1` such events are left unassigned.

## Gaussian parameters and Time
`gaussian_filter` applies inclusive bounds on `Event_length`, `Center`, `Offset`, `Width`, `Residual`; `auto_gaussian_filter` uses median +- k robust SDs (residual bounded above only). `time_scale_hint` returns seconds per `Time` unit (ms when the maximum exceeds 1e5).

## NNLS compensation (`nnls_comp`, `estimate_spillover`)
CATALYST `compCytof(method = "nnls")`. Observed `y = x S`; each event solves `min ||S^T x - y||, x >= 0` by Lawson-Hanson on the Gram form, warm-started from the unconstrained solution. `estimate_spillover` takes, for each single-stain bead control, the events above an Otsu cutoff on its own channel and the median of `x_j / x_i`; values below 1e-3 are zeroed. CATALYST additionally debarcodes controls and fits per-channel; here the control must contain mostly its own metal.
