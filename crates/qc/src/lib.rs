//! Automated event QC. Four independent detectors produce per-event flags that are combined
//! into one keep mask and a serialisable [`QcReport`]:
//!
//! * flow rate (flowAI-style): events/second per time bin, robust outliers in log space;
//! * signal stability (PeacoQC-inspired, not a port): per-bin channel levels (mean of values
//!   clipped to the global 1st..99th percentiles, which unlike a median does not jump between the
//!   modes of a bimodal channel) against a robust global reference with a noise floor from the
//!   event-level spread; per channel only runs of consecutive bins with a minimum effect size
//!   count, then short-run smoothing; each flagged bin names the channel(s) responsible;
//! * range margins: events at the `$PnR` ceiling (and scatter at the floor);
//! * doublets: FSC-A / FSC-H ratio band.
//!
//! Everything is deterministic and works on plain `&[f32]` columns. Details in
//! `docs/engineering/algorithms/qc.md`.

#![forbid(unsafe_code)]

mod binning;
mod detectors;
mod robust;

use std::collections::BTreeMap;

use flowstate_frame::bitset::Bitset;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, thiserror::Error)]
pub enum QcError {
    #[error("column {name:?} has {got} events, expected {expected}")]
    LengthMismatch {
        name: String,
        expected: usize,
        got: usize,
    },
    #[error("QC settings are not valid: {0}")]
    BadParams(String),
    #[error("QC cancelled")]
    Cancelled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChannelKind {
    Scatter,
    Fluor,
    /// Time, derived or unknown channels: never margin-checked or signal-checked.
    Other,
}

#[derive(Debug, Clone, Copy)]
pub struct Channel<'a> {
    pub name: &'a str,
    pub data: &'a [f32],
    /// `$PnR`, when known.
    pub range: Option<f64>,
    pub kind: ChannelKind,
}

#[derive(Debug, Clone, Default)]
pub struct QcInput<'a> {
    pub n_events: usize,
    /// Raw Time column (ticks).
    pub time: Option<&'a [f32]>,
    /// Seconds per Time tick (`$TIMESTEP`; the FCS default is 0.01).
    pub time_step: f64,
    pub channels: Vec<Channel<'a>>,
    pub fsc_a: Option<&'a [f32]>,
    pub fsc_h: Option<&'a [f32]>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case")]
pub enum FlowRateBinning {
    /// Fixed number of events per bin (the last short bin merges into the previous one).
    Events { n: usize },
    /// Fixed-duration bins; empty bins count as a rate of zero.
    Seconds { s: f64 },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct QcParams {
    pub flow_rate: bool,
    pub signal: bool,
    pub margin: bool,
    pub doublet: bool,

    pub flow_binning: FlowRateBinning,
    /// Robust z threshold on ln(rate).
    pub flow_k: f64,
    /// Ignore deviations smaller than this relative change in rate (0.3 = +-30%).
    pub flow_min_rel_dev: f64,
    /// Flag only rate increases/decreases beyond the threshold (two-sided by default).
    pub flow_two_sided: bool,

    /// Channels to check for drift; `None` = every fluorescence channel.
    pub signal_channels: Option<Vec<String>>,
    pub signal_bin_events: usize,
    pub signal_k: f64,
    /// Good stretches shorter than this many bins that touch a flagged bin are flagged too.
    pub signal_min_good_run: usize,
    pub signal_min_bins: usize,
    /// A channel's flagged bins count only in runs of at least this many consecutive bins.
    pub signal_min_run: usize,
    /// Minimum shift of a bin level from the channel's reference, as a fraction of the channel's
    /// spread (SD of the clipped event values), for the bin to count as drift.
    pub signal_min_effect: f64,

    /// Flag events at/above `range - margin_high_offset`.
    pub margin_high: bool,
    pub margin_high_offset: f64,
    /// Flag scatter events at/below `margin_low_value`.
    pub margin_scatter_low: bool,
    /// Flag fluorescence events at/below `margin_low_value` (off by default: negatives are legitimate).
    pub margin_fluor_low: bool,
    pub margin_low_value: f64,

    pub doublet_k: f64,
    pub doublet_two_sided: bool,
}

impl Default for QcParams {
    fn default() -> Self {
        Self {
            flow_rate: true,
            signal: true,
            margin: true,
            doublet: true,
            flow_binning: FlowRateBinning::Events { n: 100 },
            flow_k: 4.0,
            flow_min_rel_dev: 0.3,
            flow_two_sided: true,
            signal_channels: None,
            signal_bin_events: 200,
            signal_k: 4.0,
            signal_min_good_run: 3,
            signal_min_bins: 6,
            signal_min_run: 3,
            signal_min_effect: 0.05,
            margin_high: true,
            margin_high_offset: 1.0,
            margin_scatter_low: true,
            margin_fluor_low: false,
            margin_low_value: 0.0,
            doublet_k: 3.5,
            doublet_two_sided: false,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ByReason {
    pub flow_rate: usize,
    pub signal: usize,
    pub margin: usize,
    pub doublet: usize,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct FlowRateSeries {
    pub bin_centers: Vec<f64>,
    pub rates: Vec<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FlaggedBin {
    pub reason: String,
    pub bin: usize,
    pub start_s: f64,
    pub end_s: f64,
    pub n_events: usize,
    /// Channels responsible for a signal flag (empty for other reasons).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub channels: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct QcReport {
    pub n_events: usize,
    pub n_removed: usize,
    /// Events flagged per reason; an event can count under several.
    pub by_reason: ByReason,
    pub flow_rate: FlowRateSeries,
    pub signal_bin_centers: Vec<f64>,
    /// Per-bin signal level per channel (clipped mean; the name is kept for compatibility).
    pub channel_medians: BTreeMap<String, Vec<f64>>,
    pub flagged_bins: Vec<FlaggedBin>,
    pub warnings: Vec<String>,
}

pub struct QcResult {
    /// `true` = keep. Bit i corresponds to event i in file order.
    pub keep: Bitset,
    pub flow_rate: Bitset,
    pub signal: Bitset,
    pub margin: Bitset,
    pub doublet: Bitset,
    pub report: QcReport,
}

impl QcResult {
    pub fn keep_vec(&self) -> Vec<bool> {
        (0..self.keep.len()).map(|i| self.keep.get(i)).collect()
    }
}

/// Run the enabled detectors. `progress(fraction)` is called between stages; returning `false`
/// cancels with [`QcError::Cancelled`].
pub fn run_qc(
    input: &QcInput<'_>,
    params: &QcParams,
    progress: &mut dyn FnMut(f32) -> bool,
) -> Result<QcResult, QcError> {
    validate(input, params)?;
    let n = input.n_events;
    let mut report = QcReport {
        n_events: n,
        ..QcReport::default()
    };
    let mut flow = Bitset::zeros(n);
    let mut signal = Bitset::zeros(n);
    let mut margin = Bitset::zeros(n);
    let mut doublet = Bitset::zeros(n);

    let mut tick = |f: f32| -> Result<(), QcError> {
        if progress(f) {
            Ok(())
        } else {
            Err(QcError::Cancelled)
        }
    };
    tick(0.0)?;

    let ordered = binning::time_order(input, &mut report.warnings);
    if params.flow_rate || params.signal {
        match &ordered {
            Some(t) => {
                if params.flow_rate {
                    detectors::flow_rate(t, params, &mut flow, &mut report);
                }
                tick(0.25)?;
                if params.signal {
                    detectors::signal(input, t, params, &mut signal, &mut report, &mut |f| {
                        tick(0.25 + 0.4 * f)
                    })?;
                }
            }
            None => report.warnings.push(
                "no usable Time channel: flow-rate and signal-stability checks were skipped".into(),
            ),
        }
    }
    tick(0.65)?;
    if params.margin {
        detectors::margin(input, params, &mut margin, &mut report.warnings);
    }
    tick(0.85)?;
    if params.doublet {
        detectors::doublet(input, params, &mut doublet, &mut report.warnings);
    }
    tick(0.95)?;

    let mut keep = Bitset::ones(n);
    report.by_reason = ByReason {
        flow_rate: flow.count(),
        signal: signal.count(),
        margin: margin.count(),
        doublet: doublet.count(),
    };
    for b in [&flow, &signal, &margin, &doublet] {
        for i in b.iter_ones() {
            keep.clear(i);
        }
    }
    report.n_removed = n - keep.count();
    tick(1.0)?;
    Ok(QcResult {
        keep,
        flow_rate: flow,
        signal,
        margin,
        doublet,
        report,
    })
}

fn validate(input: &QcInput<'_>, p: &QcParams) -> Result<(), QcError> {
    let n = input.n_events;
    let check = |name: &str, len: usize| {
        if len == n {
            Ok(())
        } else {
            Err(QcError::LengthMismatch {
                name: name.to_string(),
                expected: n,
                got: len,
            })
        }
    };
    if let Some(t) = input.time {
        check("Time", t.len())?;
    }
    if let Some(a) = input.fsc_a {
        check("FSC-A", a.len())?;
    }
    if let Some(h) = input.fsc_h {
        check("FSC-H", h.len())?;
    }
    for c in &input.channels {
        check(c.name, c.data.len())?;
    }
    let pos = |v: f64, what: &str| {
        if v.is_finite() && v > 0.0 {
            Ok(())
        } else {
            Err(QcError::BadParams(format!("{what} must be greater than 0")))
        }
    };
    pos(p.flow_k, "the flow-rate threshold")?;
    pos(p.signal_k, "the signal-drift threshold")?;
    pos(p.doublet_k, "the doublet threshold")?;
    if p.flow_min_rel_dev.is_nan() || p.flow_min_rel_dev < 0.0 {
        return Err(QcError::BadParams(
            "the minimum relative flow-rate change must be 0 or more".into(),
        ));
    }
    if input.time.is_some() {
        pos(input.time_step, "the time step ($TIMESTEP)")?;
    }
    match p.flow_binning {
        FlowRateBinning::Events { n } if n < 10 => {
            return Err(QcError::BadParams(
                "flow-rate bins need at least 10 events".into(),
            ));
        }
        FlowRateBinning::Seconds { s } => pos(s, "the flow-rate bin length")?,
        FlowRateBinning::Events { .. } => {}
    }
    if p.signal_min_effect.is_nan() || p.signal_min_effect < 0.0 {
        return Err(QcError::BadParams(
            "the minimum drift effect must be 0 or more".into(),
        ));
    }
    if p.signal_bin_events < 20 {
        return Err(QcError::BadParams(
            "signal-drift bins need at least 20 events".into(),
        ));
    }
    Ok(())
}
