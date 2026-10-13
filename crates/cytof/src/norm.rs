//! Bead normalisation (Finck et al. 2013; CATALYST `normCytof`).
//!
//! 1. Bead events are events whose *minimum* bead-channel asinh value exceeds a cutoff (Otsu by
//!    default), refined by a Mahalanobis filter in bead-channel space.
//! 2. Bead intensities are smoothed with a running median over a window of beads (file order is
//!    acquisition order).
//! 3. Each bead's slope is the least-squares multiplier of the baseline that reproduces its smoothed
//!    intensities; slopes are interpolated linearly in event index to every event.
//! 4. Every selected channel is divided by its event's slope.
//!
//! Bead-bead doublets (total bead signal well above the smoothed expectation) are excluded from the
//! smoothing and can be removed from the output.

use flowstate_frame::EventFrame;
use serde::{Deserialize, Serialize};

use crate::linalg::{chi2_quantile, invert, mahalanobis_sq, mean_cov, median, otsu};
use crate::{CytofError, asinh_cofactor};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct BeadConfig {
    /// Bead channels, matched by exact `$PnN` or case-insensitive prefix (`"Eu151"` matches `"Eu151Di"`).
    pub channels: Vec<String>,
    /// Running-median window, in beads.
    pub window: usize,
    /// Target per-channel bead intensities; default is the median of the smoothed bead intensities.
    pub baseline: Option<Vec<f64>>,
    /// asinh cofactor used to identify beads (not used for the correction itself).
    pub cofactor: f64,
    /// Cutoff on the minimum transformed bead-channel value; `None` picks it with Otsu.
    pub bead_cutoff: Option<f64>,
    /// Beads farther than this chi-square quantile from the bead cluster are dropped.
    pub mahal_quantile: f64,
    /// A bead whose total signal exceeds `doublet_ratio` x its smoothed expectation is a doublet.
    pub doublet_ratio: f64,
    pub remove_beads: bool,
    pub remove_doublets: bool,
    /// Channels to correct; default is every column except Time / Event_length / Gaussian parameters.
    pub apply_to: Option<Vec<String>>,
}

impl Default for BeadConfig {
    fn default() -> Self {
        Self {
            channels: ["Ce140", "Eu151", "Eu153", "Ho165", "Lu175"]
                .map(String::from)
                .to_vec(),
            window: 500,
            baseline: None,
            cofactor: 5.0,
            bead_cutoff: None,
            mahal_quantile: 0.999,
            doublet_ratio: 1.5,
            remove_beads: true,
            remove_doublets: true,
            apply_to: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NormReport {
    pub bead_channels: Vec<String>,
    /// Beads used for smoothing (doublets excluded).
    pub n_beads: usize,
    pub n_bead_doublets: usize,
    /// `(event index, slope)` at every smoothing bead, in file order.
    pub slopes_over_time: Vec<(usize, f64)>,
    pub baseline: Vec<f64>,
    pub bead_threshold: f64,
}

#[derive(Debug, Clone)]
pub struct NormResult {
    /// `(column index, corrected values)` for every corrected column; the frame is not mutated.
    pub corrected: Vec<(usize, Vec<f32>)>,
    /// All identified bead events, including doublets.
    pub is_bead: Vec<bool>,
    pub is_bead_doublet: Vec<bool>,
    /// Events to keep after the `remove_*` options.
    pub keep: Vec<bool>,
    /// Slope applied to every event (the division factor).
    pub slopes: Vec<f64>,
    pub report: NormReport,
}

fn find_channel(frame: &EventFrame, want: &str) -> Option<usize> {
    if let Some(i) = frame.column_index(want) {
        return Some(i);
    }
    let w = want.to_ascii_lowercase();
    frame
        .columns()
        .iter()
        .position(|c| c.meta.name.to_ascii_lowercase().starts_with(&w))
}

fn is_non_mass(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "time" | "event_length" | "center" | "offset" | "width" | "residual" | "event#"
    )
}

/// Running median of `vals` over a window of `w` entries clamped to the array (never shrinks).
fn running_median(vals: &[f64], w: usize) -> Vec<f64> {
    let n = vals.len();
    let w = w.clamp(1, n.max(1));
    let mut buf: Vec<f64> = Vec::with_capacity(w);
    (0..n)
        .map(|i| {
            let start = i.saturating_sub(w / 2).min(n - w);
            buf.clear();
            buf.extend_from_slice(&vals[start..start + w]);
            median(&mut buf).unwrap_or(f64::NAN)
        })
        .collect()
}

/// Smoothed bead intensities (`beads x channels`, row-major) and the slope at each bead.
fn smooth_and_slope(
    raw: &[Vec<f64>],
    window: usize,
    baseline: Option<&[f64]>,
) -> (Vec<Vec<f64>>, Vec<f64>, Vec<f64>) {
    let k = raw.len();
    let smoothed: Vec<Vec<f64>> = raw.iter().map(|c| running_median(c, window)).collect();
    let nb = raw.first().map_or(0, Vec::len);
    let base: Vec<f64> = match baseline {
        Some(b) => b.to_vec(),
        None => smoothed
            .iter()
            .map(|c| median(&mut c.clone()).unwrap_or(f64::NAN))
            .collect(),
    };
    let denom: f64 = base.iter().map(|b| b * b).sum();
    let slopes = (0..nb)
        .map(|j| {
            let num: f64 = (0..k).map(|c| smoothed[c][j] * base[c]).sum();
            num / denom
        })
        .collect();
    (smoothed, base, slopes)
}

pub fn normalize_beads(frame: &EventFrame, cfg: &BeadConfig) -> Result<NormResult, CytofError> {
    let n = frame.n_events();
    if cfg.channels.is_empty() {
        return Err(CytofError::Invalid("no bead channels given".into()));
    }
    if let Some(b) = &cfg.baseline
        && b.len() != cfg.channels.len()
    {
        return Err(CytofError::Invalid(
            "baseline length must equal the number of bead channels".into(),
        ));
    }
    let mut bead_cols = Vec::with_capacity(cfg.channels.len());
    for want in &cfg.channels {
        bead_cols.push(
            find_channel(frame, want).ok_or_else(|| CytofError::MissingChannel(want.clone()))?,
        );
    }
    let k = bead_cols.len();
    let data: Vec<&[f32]> = bead_cols
        .iter()
        .map(|&i| frame.columns()[i].data.as_slice())
        .collect();

    // 1. bead identification
    let min_t: Vec<f64> = (0..n)
        .map(|i| {
            data.iter()
                .map(|c| asinh_cofactor(c[i], cfg.cofactor))
                .fold(f64::INFINITY, f64::min)
        })
        .map(|v| if v.is_finite() { v } else { f64::NAN })
        .collect();
    let finite: Vec<f64> = min_t.iter().copied().filter(|v| v.is_finite()).collect();
    let threshold = match cfg.bead_cutoff {
        Some(t) => t,
        None => otsu(&finite, 256)
            .ok_or_else(|| CytofError::TooFew("no finite bead-channel values".into()))?,
    };
    let all_cand: Vec<usize> = (0..n).filter(|&i| min_t[i] > threshold).collect();
    let mut cand = all_cand.clone();
    for _ in 0..2 {
        if cand.len() < k + 5 {
            break;
        }
        let pts: Vec<f64> = cand
            .iter()
            .flat_map(|&i| data.iter().map(move |c| asinh_cofactor(c[i], cfg.cofactor)))
            .collect();
        let (mean, cov) = mean_cov(&pts, cand.len(), k, 1e-9);
        let Ok(inv) = invert(&cov, k) else { break };
        let cutoff = chi2_quantile(cfg.mahal_quantile, k);
        let kept: Vec<usize> = cand
            .iter()
            .zip(pts.chunks_exact(k))
            .filter(|(_, p)| mahalanobis_sq(p, &mean, &inv) <= cutoff)
            .map(|(&i, _)| i)
            .collect();
        if kept.len() == cand.len() {
            break;
        }
        cand = kept;
    }
    if cand.len() < 2 {
        return Err(CytofError::TooFew(format!(
            "only {} bead events found with threshold {threshold:.3}",
            cand.len()
        )));
    }
    let mut is_bead = vec![false; n];
    for &i in &cand {
        is_bead[i] = true;
    }

    // 2./3. smoothing with doublets excluded
    let raw_of = |idx: &[usize]| -> Vec<Vec<f64>> {
        data.iter()
            .map(|c| idx.iter().map(|&i| c[i] as f64).collect())
            .collect()
    };
    let raw = raw_of(&cand);
    let (sm0, base0, _) = smooth_and_slope(&raw, cfg.window, cfg.baseline.as_deref());
    let mut is_doublet = vec![false; n];
    // Candidates far from the bead cluster are doublets only if their total signal is well above the
    // local bead expectation; otherwise they are cells that happen to be bright in every bead channel.
    for &i in &all_cand {
        if is_bead[i] {
            continue;
        }
        let j = cand.partition_point(|&c| c < i).min(cand.len() - 1);
        let obs: f64 = data.iter().map(|c| c[i] as f64).sum();
        let exp: f64 = (0..k).map(|c| sm0[c][j]).sum();
        if exp > 0.0 && obs / exp > cfg.doublet_ratio {
            is_bead[i] = true;
            is_doublet[i] = true;
        }
    }
    let mut singles: Vec<usize> = Vec::with_capacity(cand.len());
    for (j, &i) in cand.iter().enumerate() {
        let obs: f64 = (0..k).map(|c| raw[c][j]).sum();
        let exp: f64 = (0..k).map(|c| sm0[c][j]).sum();
        if exp > 0.0 && obs / exp > cfg.doublet_ratio {
            is_doublet[i] = true;
        } else {
            singles.push(i);
        }
    }
    let (positions, slopes_at_beads, baseline) = if singles.len() < 2 {
        let (_, _, s) = smooth_and_slope(&raw, cfg.window, Some(&base0));
        (cand.clone(), s, base0)
    } else {
        let raw = raw_of(&singles);
        let (_, base, s) = smooth_and_slope(&raw, cfg.window, cfg.baseline.as_deref());
        (singles.clone(), s, base)
    };

    // linear interpolation of the slope over event index
    let mut slopes = vec![f64::NAN; n];
    let mut seg = 0usize;
    for (i, slot) in slopes.iter_mut().enumerate() {
        while seg + 1 < positions.len() && positions[seg + 1] <= i {
            seg += 1;
        }
        *slot = if i <= positions[0] {
            slopes_at_beads[0]
        } else if seg + 1 >= positions.len() {
            slopes_at_beads[positions.len() - 1]
        } else {
            let (p0, p1) = (positions[seg] as f64, positions[seg + 1] as f64);
            let t = (i as f64 - p0) / (p1 - p0);
            slopes_at_beads[seg] * (1.0 - t) + slopes_at_beads[seg + 1] * t
        };
    }

    // 4. correction
    let targets: Vec<usize> = match &cfg.apply_to {
        Some(names) => names
            .iter()
            .map(|nm| find_channel(frame, nm).ok_or_else(|| CytofError::MissingChannel(nm.clone())))
            .collect::<Result<_, _>>()?,
        None => (0..frame.n_columns())
            .filter(|&i| !is_non_mass(&frame.columns()[i].meta.name))
            .collect(),
    };
    let corrected = targets
        .iter()
        .map(|&ci| {
            let col = &frame.columns()[ci].data;
            let out = col
                .iter()
                .zip(&slopes)
                .map(|(&x, &s)| {
                    if s.is_finite() && s > 0.0 {
                        (x as f64 / s) as f32
                    } else {
                        f32::NAN
                    }
                })
                .collect();
            (ci, out)
        })
        .collect();

    let keep = (0..n)
        .map(|i| !(cfg.remove_beads && is_bead[i]) && !(cfg.remove_doublets && is_doublet[i]))
        .collect();
    let slopes_over_time = positions
        .iter()
        .copied()
        .zip(slopes_at_beads.iter().copied())
        .collect();
    let n_doublets = is_doublet.iter().filter(|&&d| d).count();
    Ok(NormResult {
        corrected,
        is_bead,
        is_bead_doublet: is_doublet,
        keep,
        slopes,
        report: NormReport {
            bead_channels: bead_cols
                .iter()
                .map(|&i| frame.columns()[i].meta.name.clone())
                .collect(),
            n_beads: positions.len(),
            n_bead_doublets: n_doublets,
            slopes_over_time,
            baseline,
            bead_threshold: threshold,
        },
    })
}
