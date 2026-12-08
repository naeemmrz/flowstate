use flowstate_frame::bitset::Bitset;

use crate::binning::{TimeOrder, event_bins, second_bins};
use crate::robust::{iterative_outliers, median, median_in_place, median_sigma, quantile_in_place};
use crate::{
    ChannelKind, FlaggedBin, FlowRateBinning, FlowRateSeries, QcError, QcInput, QcParams, QcReport,
};

fn mark(t: &TimeOrder, starts: &[usize], bin: usize, into: &mut Bitset) {
    for pos in starts[bin]..starts[bin + 1] {
        into.set(t.order[pos] as usize);
    }
}

fn bin_times(t: &TimeOrder, starts: &[usize], bin: usize) -> (f64, f64) {
    let a = starts[bin];
    let b = starts[bin + 1];
    let start = t.times_s.get(a).copied().unwrap_or(0.0);
    let end = if b > a {
        t.times_s[b - 1] + t.time_step
    } else {
        start
    };
    (start, end)
}

pub(crate) fn flow_rate(t: &TimeOrder, p: &QcParams, flow: &mut Bitset, report: &mut QcReport) {
    let total = t.times_s.len();
    let (starts, fixed_s) = match p.flow_binning {
        FlowRateBinning::Events { n } => (event_bins(total, n), None),
        FlowRateBinning::Seconds { s } => (second_bins(&t.times_s, s), Some(s)),
    };
    let n_bins = starts.len() - 1;
    if n_bins < 5 {
        report
            .warnings
            .push("too few time bins for the flow-rate check; it was skipped".into());
        return;
    }
    let mut centers = Vec::with_capacity(n_bins);
    let mut rates = Vec::with_capacity(n_bins);
    for b in 0..n_bins {
        let count = (starts[b + 1] - starts[b]) as f64;
        let (start, end, duration) = match fixed_s {
            Some(s) => {
                let t0 = t.times_s[0] + b as f64 * s;
                (t0, t0 + s, s)
            }
            None => {
                let start = t.times_s[starts[b]];
                let end = if b + 1 < n_bins {
                    t.times_s[starts[b + 1]]
                } else {
                    t.times_s[total - 1] + t.time_step
                };
                (start, end, (end - start).max(t.time_step))
            }
        };
        centers.push(0.5 * (start + end));
        rates.push(count / duration);
    }
    let logs: Vec<f64> = rates.iter().map(|r| libm::log(r.max(1e-3))).collect();
    let flags = iterative_outliers(
        &logs,
        p.flow_k,
        0.0,
        libm::log(1.0 + p.flow_min_rel_dev),
        p.flow_two_sided,
    );
    for (b, &f) in flags.iter().enumerate() {
        if f {
            mark(t, &starts, b, flow);
            let (s, e) = bin_times(t, &starts, b);
            report.flagged_bins.push(FlaggedBin {
                reason: "flow_rate".into(),
                bin: b,
                start_s: s,
                end_s: e,
                n_events: starts[b + 1] - starts[b],
                channels: Vec::new(),
            });
        }
    }
    report.flow_rate = FlowRateSeries {
        bin_centers: centers,
        rates,
    };
}

pub(crate) fn signal(
    input: &QcInput<'_>,
    t: &TimeOrder,
    p: &QcParams,
    signal: &mut Bitset,
    report: &mut QcReport,
    progress: &mut dyn FnMut(f32) -> Result<(), QcError>,
) -> Result<(), QcError> {
    let total = t.times_s.len();
    let starts = event_bins(total, p.signal_bin_events);
    let n_bins = starts.len() - 1;
    if n_bins < p.signal_min_bins {
        report
            .warnings
            .push("too few time bins for the signal-stability check; it was skipped".into());
        return Ok(());
    }
    let channels: Vec<_> = input
        .channels
        .iter()
        .filter(|c| match &p.signal_channels {
            Some(names) => names.iter().any(|n| n == c.name),
            None => c.kind == ChannelKind::Fluor,
        })
        .collect();
    if channels.is_empty() {
        report
            .warnings
            .push("no channels selected for the signal-stability check".into());
        return Ok(());
    }
    let mut bin_flag = vec![false; n_bins];
    let mut bin_channels: Vec<Vec<String>> = vec![Vec::new(); n_bins];
    let median_bin = {
        let mut sizes: Vec<f64> = (0..n_bins)
            .map(|b| (starts[b + 1] - starts[b]) as f64)
            .collect();
        median_in_place(&mut sizes).unwrap_or(1.0).max(1.0)
    };
    for (ci, c) in channels.iter().enumerate() {
        progress(ci as f32 / channels.len() as f32)?;
        // Per-bin mean of values clipped to the channel's global 1st..99th percentiles. Unlike a
        // per-bin median it moves smoothly with the mix of populations, so a bimodal channel does
        // not jump between its modes from bin to bin; clipping keeps it robust to outliers.
        let mut all: Vec<f64> = c
            .data
            .iter()
            .map(|&v| f64::from(v))
            .filter(|v| v.is_finite())
            .collect();
        let Some((lo, hi)) = clip_range(&mut all) else {
            continue;
        };
        let clip = |v: f64| v.clamp(lo, hi);
        let mut levels = Vec::with_capacity(n_bins);
        for b in 0..n_bins {
            let (mut sum, mut k) = (0.0, 0usize);
            for pos in starts[b]..starts[b + 1] {
                let v = f64::from(c.data[t.order[pos] as usize]);
                if v.is_finite() {
                    sum += clip(v);
                    k += 1;
                }
            }
            levels.push(if k > 0 { sum / k as f64 } else { f64::NAN });
        }
        // noise floor: standard error of a bin mean of the clipped values
        let n_all = all.len() as f64;
        let mean = all.iter().map(|&v| clip(v)).sum::<f64>() / n_all;
        let sd = (all.iter().map(|&v| (clip(v) - mean).powi(2)).sum::<f64>() / n_all).sqrt();
        let floor = sd / median_bin.sqrt();
        let mut flags = iterative_outliers(&levels, p.signal_k, floor, 0.0, true);
        // effect size against the level of the unflagged bins, then minimum run length
        let mut good: Vec<f64> = levels
            .iter()
            .zip(&flags)
            .filter(|&(v, f)| !*f && v.is_finite())
            .map(|(v, _)| *v)
            .collect();
        if let Some(reference) = median_in_place(&mut good) {
            let min_shift = p.signal_min_effect * sd;
            for (f, &v) in flags.iter_mut().zip(&levels) {
                *f &= (v - reference).abs() >= min_shift;
            }
        }
        drop_short_runs(&mut flags, p.signal_min_run);
        smooth_short_good_runs(&mut flags, p.signal_min_good_run);
        for (b, &f) in flags.iter().enumerate() {
            if f {
                bin_flag[b] = true;
                bin_channels[b].push(c.name.to_string());
            }
        }
        report.channel_medians.insert(c.name.to_string(), levels);
    }
    report.signal_bin_centers = (0..n_bins)
        .map(|b| {
            let (s, e) = bin_times(t, &starts, b);
            0.5 * (s + e)
        })
        .collect();
    for (b, &f) in bin_flag.iter().enumerate() {
        if f {
            mark(t, &starts, b, signal);
            let (s, e) = bin_times(t, &starts, b);
            report.flagged_bins.push(FlaggedBin {
                reason: "signal".into(),
                bin: b,
                start_s: s,
                end_s: e,
                n_events: starts[b + 1] - starts[b],
                channels: std::mem::take(&mut bin_channels[b]),
            });
        }
    }
    Ok(())
}

/// Flagged stretches shorter than `min_run` consecutive bins are cleared (isolated noisy bins).
fn drop_short_runs(flags: &mut [bool], min_run: usize) {
    if min_run <= 1 {
        return;
    }
    let n = flags.len();
    let mut i = 0;
    while i < n {
        if !flags[i] {
            i += 1;
            continue;
        }
        let start = i;
        while i < n && flags[i] {
            i += 1;
        }
        if i - start < min_run {
            flags[start..i].iter_mut().for_each(|f| *f = false);
        }
    }
}

/// Global 1st and 99th percentiles (reorders `v`); `None` when empty.
fn clip_range(v: &mut [f64]) -> Option<(f64, f64)> {
    let lo = quantile_in_place(v, 0.01)?;
    let hi = quantile_in_place(v, 0.99)?;
    Some((lo, hi))
}

/// Un-flagged stretches shorter than `min_run` bins that touch a flagged bin are flagged as well,
/// so a drift is removed as one contiguous region rather than leaving stray good slivers.
fn smooth_short_good_runs(flags: &mut [bool], min_run: usize) {
    if min_run <= 1 {
        return;
    }
    let n = flags.len();
    let mut i = 0;
    while i < n {
        if flags[i] {
            i += 1;
            continue;
        }
        let start = i;
        while i < n && !flags[i] {
            i += 1;
        }
        let touches = (start > 0 && flags[start - 1]) || (i < n && flags[i]);
        if touches && i - start < min_run {
            flags[start..i].iter_mut().for_each(|f| *f = true);
        }
    }
}

pub(crate) fn margin(
    input: &QcInput<'_>,
    p: &QcParams,
    margin: &mut Bitset,
    warnings: &mut Vec<String>,
) {
    let mut any = false;
    for c in &input.channels {
        let low = match c.kind {
            ChannelKind::Scatter => p.margin_scatter_low,
            ChannelKind::Fluor => p.margin_fluor_low,
            ChannelKind::Other => continue,
        };
        let high = match (p.margin_high, c.range) {
            (true, Some(r)) if r > 0.0 => Some(r - p.margin_high_offset),
            _ => None,
        };
        if high.is_none() && !low {
            continue;
        }
        any = true;
        for (i, &v) in c.data.iter().enumerate() {
            let v = f64::from(v);
            if !v.is_finite() {
                continue;
            }
            if high.is_some_and(|h| v >= h) || (low && v <= p.margin_low_value) {
                margin.set(i);
            }
        }
    }
    if !any {
        warnings.push("no channels to margin-check (no range information)".into());
    }
}

pub(crate) fn doublet(
    input: &QcInput<'_>,
    p: &QcParams,
    doublet: &mut Bitset,
    warnings: &mut Vec<String>,
) {
    let (Some(a), Some(h)) = (input.fsc_a, input.fsc_h) else {
        warnings
            .push("FSC-A and FSC-H are both needed for the doublet check; it was skipped".into());
        return;
    };
    let ratio = |i: usize| -> Option<f64> {
        let (a, h) = (f64::from(a[i]), f64::from(h[i]));
        (a.is_finite() && h.is_finite() && a > 0.0 && h > 0.0).then(|| a / h)
    };
    let valid: Vec<f64> = (0..a.len()).filter_map(ratio).collect();
    if valid.len() < 50 {
        warnings.push("too few events for the doublet check; it was skipped".into());
        return;
    }
    let (Some(med), Some((_, sigma))) = (median(&valid), median_sigma(&valid)) else {
        return;
    };
    let thr = p.doublet_k * sigma.max(0.02 * med.abs());
    for i in 0..a.len() {
        if let Some(r) = ratio(i) {
            let d = r - med;
            if (p.doublet_two_sided && d.abs() > thr) || (!p.doublet_two_sided && d > thr) {
                doublet.set(i);
            }
        }
    }
}
