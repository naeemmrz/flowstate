//! Single-cell debarcoding (Zunder et al. 2015; CATALYST `assignPrelim` / `applyCutoffs`).
//!
//! Per event, barcode-channel intensities are min-max normalised to [0, 1]. For a barcode `b` with
//! positive set `P` the *separation* is `min(v[P]) - max(v[not P])`; the event is assigned to the
//! barcode with the largest separation (for an m-of-n key this is the gap between the m-th and
//! (m+1)-th largest normalised values). Events are then filtered by a separation cutoff and by the
//! Mahalanobis distance (over the positive channels) to the population assigned to the same barcode.

use std::collections::HashMap;

use flowstate_frame::EventFrame;
use serde::{Deserialize, Serialize};

use crate::linalg::{chi2_quantile, invert, mahalanobis_sq, mean_cov};
use crate::{CytofError, asinh_cofactor};

/// Binary barcode key: `rows[b][c]` is true when barcode `b` is positive in barcode channel `c`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BarcodeKey {
    pub rows: Vec<Vec<bool>>,
}

impl BarcodeKey {
    pub fn new(rows: Vec<Vec<bool>>) -> Result<Self, CytofError> {
        let c = rows.first().map_or(0, Vec::len);
        if rows.is_empty() || c < 2 {
            return Err(CytofError::Invalid(
                "barcode key needs >=1 barcode and >=2 channels".into(),
            ));
        }
        for (i, r) in rows.iter().enumerate() {
            if r.len() != c {
                return Err(CytofError::Invalid(format!(
                    "barcode {i} has {} channels, expected {c}",
                    r.len()
                )));
            }
            let m = r.iter().filter(|&&p| p).count();
            if m == 0 || m == c {
                return Err(CytofError::Invalid(format!(
                    "barcode {i} must have at least one positive and one negative channel"
                )));
            }
        }
        Ok(Self { rows })
    }

    /// All `m`-of-`n` barcodes in lexicographic order (e.g. 20-choose-6 = 38 760 barcodes).
    pub fn from_choose(n: usize, m: usize) -> Result<Self, CytofError> {
        if m == 0 || m >= n || n > 64 {
            return Err(CytofError::Invalid("need 0 < m < n <= 64".into()));
        }
        let mut rows = Vec::new();
        let mut idx: Vec<usize> = (0..m).collect();
        loop {
            let mut row = vec![false; n];
            for &i in &idx {
                row[i] = true;
            }
            rows.push(row);
            let mut i = m;
            loop {
                if i == 0 {
                    return Self::new(rows);
                }
                i -= 1;
                if idx[i] != i + n - m {
                    break;
                }
            }
            idx[i] += 1;
            for j in i + 1..m {
                idx[j] = idx[j - 1] + 1;
            }
        }
    }

    pub fn n_barcodes(&self) -> usize {
        self.rows.len()
    }
    pub fn n_channels(&self) -> usize {
        self.rows.first().map_or(0, Vec::len)
    }
    fn positives(&self, b: usize) -> Vec<usize> {
        self.rows[b]
            .iter()
            .enumerate()
            .filter(|(_, p)| **p)
            .map(|(i, _)| i)
            .collect()
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct DebarcodeConfig {
    /// Barcode channels (exact `$PnN`), in key column order.
    pub channels: Vec<String>,
    /// asinh cofactor applied before normalisation; 0 means the data are already transformed.
    pub cofactor: f64,
    /// Minimum separation; `None` derives it from the separation histogram.
    pub sep_cutoff: Option<f64>,
    /// Maximum squared Mahalanobis distance; `None` uses the 99.9% chi-square quantile for the barcode size.
    pub mahal_cutoff: Option<f64>,
}

impl Default for DebarcodeConfig {
    fn default() -> Self {
        Self {
            channels: Vec::new(),
            cofactor: 5.0,
            sep_cutoff: None,
            mahal_cutoff: None,
        }
    }
}

/// Does the input look like barcoded data? Barcode channels are clearly bimodal (positive / negative)
/// and most events have a clear gap between their positive and negative channels.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BarcodeQuality {
    /// Sarle's bimodality coefficient per barcode channel (> 0.555 suggests two modes).
    pub channel_bimodality: Vec<f64>,
    /// Median separation over events with finite values.
    pub median_separation: f64,
    /// Share of events below the separation cutoff.
    pub low_separation_fraction: f64,
    pub looks_barcoded: bool,
    /// Plain-language reasons when `looks_barcoded` is false.
    pub warnings: Vec<String>,
}

/// Above this a distribution is called bimodal (the coefficient of a uniform distribution).
pub const BIMODALITY_THRESHOLD: f64 = 0.555;
/// Below this median separation the channels do not separate events into barcodes.
pub const MIN_MEDIAN_SEPARATION: f64 = 0.2;

/// Sarle's sample bimodality coefficient (skewness^2 + 1) / (excess kurtosis + bias term); 0 for
/// fewer than 4 finite values or no spread.
pub fn bimodality_coefficient(x: &[f32]) -> f64 {
    let v: Vec<f64> = x
        .iter()
        .filter(|v| v.is_finite())
        .map(|&v| v as f64)
        .collect();
    let n = v.len() as f64;
    if v.len() < 4 {
        return 0.0;
    }
    let mean = v.iter().sum::<f64>() / n;
    let (mut m2, mut m3, mut m4) = (0.0, 0.0, 0.0);
    for &x in &v {
        let d = x - mean;
        let d2 = d * d;
        m2 += d2;
        m3 += d2 * d;
        m4 += d2 * d2;
    }
    m2 /= n;
    m3 /= n;
    m4 /= n;
    if m2 <= 1e-12 {
        return 0.0;
    }
    let skew = m3 / libm::pow(m2, 1.5);
    let kurt = m4 / (m2 * m2) - 3.0;
    (skew * skew + 1.0) / (kurt + 3.0 * (n - 1.0).powi(2) / ((n - 2.0) * (n - 3.0)))
}

fn quality(cols: &[&[f32]], sep: &[f32], valid: &[bool], sep_cut: f64) -> BarcodeQuality {
    let channel_bimodality: Vec<f64> = cols.iter().map(|c| bimodality_coefficient(c)).collect();
    let mut seps: Vec<f64> = sep
        .iter()
        .zip(valid)
        .filter(|(_, ok)| **ok)
        .map(|(&s, _)| s as f64)
        .collect();
    let n = seps.len();
    let low = seps.iter().filter(|&&s| s < sep_cut).count();
    let median_separation = if n == 0 {
        0.0
    } else {
        let mid = n / 2;
        let (_, m, _) = seps.select_nth_unstable_by(mid, f64::total_cmp);
        *m
    };
    let flat = channel_bimodality
        .iter()
        .filter(|&&b| b <= BIMODALITY_THRESHOLD)
        .count();
    let mut warnings = Vec::new();
    if flat > 0 {
        warnings.push(format!(
            "{flat} of {} selected channels show no clear positive and negative population",
            cols.len()
        ));
    }
    if median_separation < MIN_MEDIAN_SEPARATION {
        warnings.push(format!(
            "most events have no clear gap between positive and negative barcode channels (median separation {median_separation:.2})"
        ));
    }
    BarcodeQuality {
        channel_bimodality,
        median_separation,
        low_separation_fraction: if n == 0 { 1.0 } else { low as f64 / n as f64 },
        looks_barcoded: warnings.is_empty(),
        warnings,
    }
}

#[derive(Debug, Clone)]
pub struct DebarcodeResult {
    /// Final assignment after both filters.
    pub assignment: Vec<Option<u32>>,
    /// Best barcode before any filter (`None` when the event does not map to a barcode in the key).
    pub raw_assignment: Vec<Option<u32>>,
    pub separation: Vec<f32>,
    /// Squared Mahalanobis distance to the assigned barcode population (NaN if unassigned or too small a population).
    pub mahalanobis: Vec<f32>,
    /// Events per barcode after filtering.
    pub counts: Vec<usize>,
    /// `counts / n_events`; the sum is the overall yield.
    pub yields: Vec<f64>,
    pub sep_cutoff: f64,
    pub mahal_cutoff: f64,
    pub quality: BarcodeQuality,
}

/// Default Mahalanobis cutoff for barcodes with `n_positive` positive channels.
pub fn default_mahal_cutoff(n_positive: usize) -> f64 {
    chi2_quantile(0.999, n_positive)
}

/// Valley-based separation cutoff: the emptiest region left of the main mode, clamped to [0.05, 0.5].
fn auto_sep_cutoff(seps: &[f32]) -> f64 {
    const BINS: usize = 50;
    let mut h = [0f64; BINS];
    let mut any = false;
    for &s in seps.iter().filter(|s| s.is_finite() && **s > 0.0) {
        h[((s.clamp(0.0, 1.0) * BINS as f32) as usize).min(BINS - 1)] += 1.0;
        any = true;
    }
    if !any {
        return 0.1;
    }
    let sm: Vec<f64> = (0..BINS)
        .map(|i| {
            let lo = i.saturating_sub(1);
            let hi = (i + 1).min(BINS - 1);
            h[lo..=hi].iter().sum::<f64>() / (hi - lo + 1) as f64
        })
        .collect();
    let mode = sm
        .iter()
        .enumerate()
        .fold((0, -1.0), |a, (i, &v)| if v > a.1 { (i, v) } else { a })
        .0;
    if mode < 3 {
        return 0.1;
    }
    let valley = (1..mode).fold(1, |a, i| if sm[i] < sm[a] { i } else { a });
    ((valley as f64 + 0.5) / BINS as f64).clamp(0.05, 0.5)
}

/// Debarcode column data (`cols[channel][event]`, already on the intended scale).
pub fn debarcode_columns(
    cols: &[&[f32]],
    key: &BarcodeKey,
    sep_cutoff: Option<f64>,
    mahal_cutoff: Option<f64>,
) -> Result<DebarcodeResult, CytofError> {
    let nc = key.n_channels();
    if cols.len() != nc {
        return Err(CytofError::Invalid(format!(
            "{} channels given, key has {nc}",
            cols.len()
        )));
    }
    let n = cols[0].len();
    if cols.iter().any(|c| c.len() != n) {
        return Err(CytofError::Invalid(
            "barcode columns differ in length".into(),
        ));
    }
    let nb = key.n_barcodes();
    let pos: Vec<Vec<usize>> = (0..nb).map(|b| key.positives(b)).collect();
    let neg: Vec<Vec<usize>> = (0..nb)
        .map(|b| (0..nc).filter(|c| !key.rows[b][*c]).collect())
        .collect();

    // m-of-n keys resolve through the top-m channel set, which is O(c log c) instead of O(B c) per event.
    let m0 = pos[0].len();
    let masks: HashMap<u64, usize> = if nc <= 64 && pos.iter().all(|p| p.len() == m0) {
        pos.iter()
            .enumerate()
            .map(|(b, p)| (p.iter().fold(0u64, |a, &c| a | (1 << c)), b))
            .collect()
    } else {
        HashMap::new()
    };
    let fast = masks.len() == nb && nb > 0;

    let mut raw: Vec<Option<u32>> = vec![None; n];
    let mut sep = vec![0f32; n];
    let mut valid = vec![false; n];
    let mut norm = vec![0f32; n * nc];
    let mut v = vec![0f64; nc];
    let mut order: Vec<usize> = (0..nc).collect();
    for i in 0..n {
        let (mut lo, mut hi) = (f64::INFINITY, f64::NEG_INFINITY);
        let mut ok = true;
        for (c, col) in cols.iter().enumerate() {
            let x = col[i] as f64;
            if !x.is_finite() {
                ok = false;
                break;
            }
            v[c] = x;
            lo = lo.min(x);
            hi = hi.max(x);
        }
        if !ok || hi <= lo {
            continue;
        }
        valid[i] = true;
        for c in 0..nc {
            v[c] = (v[c] - lo) / (hi - lo);
            norm[i * nc + c] = v[c] as f32;
        }
        if fast {
            for (c, o) in order.iter_mut().enumerate() {
                *o = c;
            }
            order.sort_unstable_by(|&a, &b| v[b].total_cmp(&v[a]).then(a.cmp(&b)));
            let mask = order[..m0].iter().fold(0u64, |a, &c| a | (1 << c));
            sep[i] = (v[order[m0 - 1]] - v[order[m0]]) as f32;
            raw[i] = masks.get(&mask).map(|&b| b as u32);
        } else {
            let mut best = (f64::NEG_INFINITY, 0usize);
            for b in 0..nb {
                let pmin = pos[b].iter().map(|&c| v[c]).fold(f64::INFINITY, f64::min);
                let nmax = neg[b]
                    .iter()
                    .map(|&c| v[c])
                    .fold(f64::NEG_INFINITY, f64::max);
                let s = pmin - nmax;
                if s > best.0 {
                    best = (s, b);
                }
            }
            sep[i] = best.0 as f32;
            raw[i] = Some(best.1 as u32);
        }
        if sep[i] <= 0.0 {
            raw[i] = None;
        }
    }

    let sep_cut = sep_cutoff.unwrap_or_else(|| {
        let seps: Vec<f32> = (0..n)
            .filter(|&i| raw[i].is_some())
            .map(|i| sep[i])
            .collect();
        auto_sep_cutoff(&seps)
    });

    // per-barcode Mahalanobis filter over the positive channels
    let mut by_bc: Vec<Vec<usize>> = vec![Vec::new(); nb];
    for (i, r) in raw.iter().enumerate() {
        if let Some(b) = r {
            by_bc[*b as usize].push(i);
        }
    }
    let mut mahal = vec![f32::NAN; n];
    let mut assignment: Vec<Option<u32>> = vec![None; n];
    let mut counts = vec![0usize; nb];
    let mut used_cut = mahal_cutoff.unwrap_or(0.0);
    for (b, events) in by_bc.iter().enumerate() {
        let p = &pos[b];
        let d = p.len();
        let cut = mahal_cutoff.unwrap_or_else(|| default_mahal_cutoff(d));
        if mahal_cutoff.is_none() {
            used_cut = used_cut.max(cut);
        }
        let good: Vec<usize> = events
            .iter()
            .copied()
            .filter(|&i| sep[i] as f64 >= sep_cut)
            .collect();
        if good.len() <= d + 1 {
            continue;
        }
        let normr = &norm;
        let pts: Vec<f64> = good
            .iter()
            .flat_map(|&i| p.iter().map(move |&c| normr[i * nc + c] as f64))
            .collect();
        let (mean, cov) = mean_cov(&pts, good.len(), d, 1e-6);
        let Ok(inv) = invert(&cov, d) else { continue };
        for &i in events {
            let x: Vec<f64> = p.iter().map(|&c| norm[i * nc + c] as f64).collect();
            let md = mahalanobis_sq(&x, &mean, &inv);
            mahal[i] = md as f32;
            if sep[i] as f64 >= sep_cut && md <= cut {
                assignment[i] = Some(b as u32);
                counts[b] += 1;
            }
        }
    }
    let yields = counts
        .iter()
        .map(|&c| if n == 0 { 0.0 } else { c as f64 / n as f64 })
        .collect();
    let quality = quality(cols, &sep, &valid, sep_cut);
    Ok(DebarcodeResult {
        quality,
        assignment,
        raw_assignment: raw,
        separation: sep,
        mahalanobis: mahal,
        counts,
        yields,
        sep_cutoff: sep_cut,
        mahal_cutoff: used_cut,
    })
}

/// Debarcode from a frame: `cfg.channels` name the barcode columns in key order.
pub fn debarcode(
    frame: &EventFrame,
    key: &BarcodeKey,
    cfg: &DebarcodeConfig,
) -> Result<DebarcodeResult, CytofError> {
    let mut owned: Vec<Vec<f32>> = Vec::with_capacity(cfg.channels.len());
    for name in &cfg.channels {
        let col = frame
            .column_by_name(name)
            .ok_or_else(|| CytofError::MissingChannel(name.clone()))?;
        owned.push(
            col.data
                .iter()
                .map(|&x| asinh_cofactor(x, cfg.cofactor) as f32)
                .collect(),
        );
    }
    let refs: Vec<&[f32]> = owned.iter().map(Vec::as_slice).collect();
    debarcode_columns(&refs, key, cfg.sep_cutoff, cfg.mahal_cutoff)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn choose_counts_and_validation() {
        assert_eq!(BarcodeKey::from_choose(6, 3).unwrap().n_barcodes(), 20);
        assert_eq!(BarcodeKey::from_choose(20, 6).unwrap().n_barcodes(), 38_760);
        assert!(BarcodeKey::from_choose(4, 4).is_err());
        assert!(BarcodeKey::new(vec![vec![true, true], vec![true, false, false]]).is_err());
        assert!(BarcodeKey::new(vec![vec![true, true]]).is_err());
    }

    #[test]
    fn generic_path_for_mixed_key_sizes() {
        let key = BarcodeKey::new(vec![vec![true, false, false], vec![true, true, false]]).unwrap();
        // event 0 -> barcode 0, event 1 -> barcode 1
        let c0 = [1.0f32, 1.0];
        let c1 = [0.0f32, 1.0];
        let c2 = [0.0f32, 0.0];
        let r = debarcode_columns(&[&c0, &c1, &c2], &key, Some(0.1), Some(1e9)).unwrap();
        assert_eq!(r.raw_assignment, vec![Some(0), Some(1)]);
    }
}
