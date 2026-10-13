# Automated QC (`flowstate-qc`)

Four detectors over plain `&[f32]` columns. Each yields a per-event flag (`Bitset`), they are OR-ed into one `keep` mask, and a serialisable `QcReport` records counts, series and flagged time bins. Everything is deterministic (no RNG, no threads) and is O(n) per channel.

Entry point: `run_qc(&QcInput, &QcParams, progress) -> Result<QcResult, QcError>`. `progress(f)` is called between stages and per signal channel; returning `false` yields `QcError::Cancelled`. Time is `Time * time_step` seconds (`$TIMESTEP`, FCS default 0.01); a non-monotonic Time column is stably re-ordered (with a warning).

## Flow rate (flowAI-inspired)
Events are binned by count (default 100 per bin, last short bin merged) or by fixed seconds (empty bins count as rate 0). Rate = events / bin duration, with duration floored at one time tick so repeated timestamps cannot give infinite rates. The series is analysed as `ln(rate)` with `iterative_outliers`: flag values beyond `flow_k` (4.0) robust sigmas (1.4826 x MAD) of the median and also beyond a relative-change floor (`flow_min_rel_dev`, 0.3 = +-30%); median and MAD are recomputed on the survivors until stable (max 10 passes), so a large burst cannot hide itself by inflating the scale. Two-sided by default (bursts and clogs/dropouts).

Difference from flowAI: flowAI uses a generalised ESD test plus a change-point pass on 1/10 s bins; this is the iterative-threshold variant and does not claim numerical parity.

## Signal stability (PeacoQC-inspired, not a port)
Events (in time order) are cut into bins of `signal_bin_events` (200). For every selected channel (default: all fluorescence channels) the per-bin median is compared with a robust global reference: iterative outlier detection on the bin medians, with a noise floor `1.2533 * sigma_event / sqrt(bin size)` (the sampling sd of a median) so that well-behaved channels never flag on sampling noise alone. A bin is flagged if any channel flags it. Un-flagged stretches shorter than `signal_min_good_run` (3) bins that touch a flagged bin are flagged too, so drift and steps are removed as one contiguous region. The global reference (not a running median) is deliberate: a running median would follow a slow drift and never flag it.

Difference from PeacoQC: PeacoQC identifies bins with an isolation tree and then applies MAD-based refinement on the detrended signal. This crate uses only the deterministic MAD variant. Results are comparable in spirit, not identical.

## Margins
Events at or above `range - margin_high_offset` (`$PnR`, offset 1.0 because integer ADC maxima are `range - 1`) in any scatter or fluorescence channel. Scatter events at or below `margin_low_value` (0) are flagged by default; fluorescence lower margins are off because negative values are legitimate after compensation. Channels of kind `Other` (Time, derived) are never checked.

## Doublets
The ratio FSC-A / FSC-H over events with both positive. Flag `ratio - median > doublet_k * max(sigma, 0.02 * median)` (k = 3.5, upper side only by default; `doublet_two_sided` also flags low ratios). The 2 % relative floor stops a collapsed MAD from flagging everything. Needs at least 50 valid events.

## Skips and warnings
No Time channel (or non-finite Time): flow-rate and signal checks are skipped with a warning. Fewer than 5 flow bins, or fewer than `signal_min_bins` (6) signal bins: that check is skipped with a warning. Missing FSC-A/FSC-H or range information skip the doublet/margin checks with a warning. Warnings live in `QcReport.warnings`.

## Validation
`crates/qc/tests/qc.rs` injects a 5x flow burst, a +400 signal step, a linear drift, saturated and zero-scatter events and 1.9x-ratio doublets into 30,000 synthetic events (five seeds). Each anomaly class is recovered at >= 90 % (margins >= 99 %), with < 5 % of the remaining clean events removed; clean data loses < 2 %. Also covered: determinism, no Time channel, non-monotonic Time, tiny/empty inputs, cancellation, validation errors, JSON round trips.
