//! Fluorescence compensation.
//!
//! A spillover matrix `S` has one row per fluorochrome (source) and one column per detector; entry
//! `S[i][j]` is the fraction of fluorochrome `i`'s signal seen in detector `j`. Observed signals are
//! `obs = true * S`, so compensation is `true = obs * S^-1`. Everything is computed in f64 with a fixed
//! summation order so results are identical on every platform and thread count.

#![forbid(unsafe_code)]

use flowstate_frame::EventFrame;
use serde::{Deserialize, Serialize};

#[derive(Debug, thiserror::Error, PartialEq)]
pub enum CompError {
    #[error("spillover has {len} values but {n} detectors need {need}")]
    BadShape { n: usize, len: usize, need: usize },
    #[error("spillover matrix is singular (pivot {0:e}) and cannot be inverted")]
    Singular(f64),
    #[error("spillover contains a non-finite value")]
    NonFinite,
    #[error("detector {0:?} is named twice in the spillover matrix")]
    DuplicateDetector(String),
    #[error("detector {0:?} is not a column of the frame")]
    MissingDetector(String),
    #[error(
        "control for detector {0:?} has too few events (or no separation) to estimate spillover"
    )]
    BadControl(String),
    #[error("no controls given")]
    NoControls,
}

/// Row-major `n*n` spillover for the named detectors (row = fluorochrome, column = detector).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CompSpec {
    pub detectors: Vec<String>,
    pub values: Vec<f64>,
}

impl CompSpec {
    pub fn new(detectors: Vec<String>, values: Vec<f64>) -> Self {
        Self { detectors, values }
    }

    pub fn identity(detectors: Vec<String>) -> Self {
        let n = detectors.len();
        let mut values = vec![0.0; n * n];
        for i in 0..n {
            values[i * n + i] = 1.0;
        }
        Self { detectors, values }
    }

    pub fn n(&self) -> usize {
        self.detectors.len()
    }

    pub fn get(&self, row: usize, col: usize) -> f64 {
        self.values[row * self.n() + col]
    }

    pub fn validate(&self) -> Result<(), CompError> {
        let n = self.n();
        // checked: n × n wraps in a 32-bit engine, and a wrapped 0 would pass as "0 values"
        if n.checked_mul(n) != Some(self.values.len()) {
            return Err(CompError::BadShape {
                n,
                len: self.values.len(),
                need: n.saturating_mul(n),
            });
        }
        for (i, d) in self.detectors.iter().enumerate() {
            if self.detectors[..i].contains(d) {
                return Err(CompError::DuplicateDetector(d.clone()));
            }
        }
        if self.values.iter().any(|v| !v.is_finite()) {
            return Err(CompError::NonFinite);
        }
        Ok(())
    }

    /// `S^-1` (row-major) by LU decomposition with partial pivoting in f64.
    pub fn invert(&self) -> Result<Vec<f64>, CompError> {
        self.validate()?;
        invert_matrix(&self.values, self.n())
    }
}

/// Invert a row-major `n*n` matrix (Gauss-Jordan with partial pivoting).
pub fn invert_matrix(m: &[f64], n: usize) -> Result<Vec<f64>, CompError> {
    if n.checked_mul(n) != Some(m.len()) {
        return Err(CompError::BadShape {
            n,
            len: m.len(),
            need: n.saturating_mul(n),
        });
    }
    let scale = m.iter().fold(0.0f64, |a, v| a.max(v.abs()));
    let mut a = m.to_vec();
    let mut inv = vec![0.0; n * n];
    for i in 0..n {
        inv[i * n + i] = 1.0;
    }
    for c in 0..n {
        let (mut p, mut best) = (c, a[c * n + c].abs());
        for r in c + 1..n {
            let v = a[r * n + c].abs();
            if v > best {
                (p, best) = (r, v);
            }
        }
        if best <= 1e-12 * scale.max(f64::MIN_POSITIVE) || !best.is_finite() {
            return Err(CompError::Singular(best));
        }
        if p != c {
            for k in 0..n {
                a.swap(c * n + k, p * n + k);
                inv.swap(c * n + k, p * n + k);
            }
        }
        let d = a[c * n + c];
        for k in 0..n {
            a[c * n + k] /= d;
            inv[c * n + k] /= d;
        }
        for r in 0..n {
            if r == c {
                continue;
            }
            let f = a[r * n + c];
            if f == 0.0 {
                continue;
            }
            for k in 0..n {
                a[r * n + k] -= f * a[c * n + k];
                inv[r * n + k] -= f * inv[c * n + k];
            }
        }
    }
    Ok(inv)
}

/// Compensate the detector columns of `frame`. Returns `(column index, compensated data)` in detector
/// order; the frame is not modified.
pub fn apply(frame: &EventFrame, spec: &CompSpec) -> Result<Vec<(usize, Vec<f32>)>, CompError> {
    let inv = spec.invert()?;
    let n = spec.n();
    let mut idx = Vec::with_capacity(n);
    for d in &spec.detectors {
        idx.push(
            frame
                .column_index(d)
                .ok_or_else(|| CompError::MissingDetector(d.clone()))?,
        );
    }
    let cols: Vec<&[f32]> = idx
        .iter()
        .map(|&i| frame.columns()[i].data.as_slice())
        .collect();
    let ev = frame.n_events();
    let mut out = Vec::with_capacity(n);
    for j in 0..n {
        let mut acc = vec![0.0f64; ev];
        for (i, col) in cols.iter().enumerate() {
            let w = inv[i * n + j];
            if w == 0.0 {
                continue;
            }
            for (a, v) in acc.iter_mut().zip(col.iter()) {
                *a += w * f64::from(*v);
            }
        }
        out.push((idx[j], acc.into_iter().map(|v| v as f32).collect()));
    }
    Ok(out)
}

/// One single-stain control: the detector the fluorochrome is measured in, and the events.
pub struct Control<'a> {
    pub detector: &'a str,
    pub frame: &'a EventFrame,
}

fn median(v: &mut [f32]) -> f64 {
    v.sort_by(f32::total_cmp);
    let n = v.len();
    if n == 0 {
        return 0.0;
    }
    if n % 2 == 1 {
        f64::from(v[n / 2])
    } else {
        (f64::from(v[n / 2 - 1]) + f64::from(v[n / 2])) / 2.0
    }
}

/// Split the events `idx` into (negative, positive) on `stained` by a 2-means threshold seeded at
/// the median; also returns the threshold.
fn split(stained: &[f32], idx: &[usize]) -> (Vec<usize>, Vec<usize>, f64) {
    let mut sorted: Vec<f32> = idx.iter().map(|&i| stained[i]).collect();
    let mut thr = median(&mut sorted);
    for _ in 0..50 {
        let (mut lo, mut nlo, mut hi, mut nhi) = (0.0f64, 0usize, 0.0f64, 0usize);
        for &i in idx {
            let v = f64::from(stained[i]);
            if v <= thr {
                lo += v;
                nlo += 1;
            } else {
                hi += v;
                nhi += 1;
            }
        }
        if nlo == 0 || nhi == 0 {
            break;
        }
        let next = (lo / nlo as f64 + hi / nhi as f64) / 2.0;
        if (next - thr).abs() < 1e-9 {
            break;
        }
        thr = next;
    }
    let (mut neg, mut pos) = (Vec::new(), Vec::new());
    for &i in idx {
        if f64::from(stained[i]) <= thr {
            neg.push(i);
        } else {
            pos.push(i);
        }
    }
    (neg, pos, thr)
}

fn median_at(col: &[f32], idx: &[usize]) -> f64 {
    let mut v: Vec<f32> = idx.iter().map(|&i| col[i]).collect();
    median(&mut v)
}

/// Events of `frame` that no detector in `detectors` holds at the top of its range ($PnR): a
/// saturated event's signal is cut off, so its spill ratio is wrong, and a few of them pull a
/// 2-means split to the top of the scale (the "positive" population becomes the saturated events).
/// A detector whose range is unknown, or that would lose more than half the events (a range that
/// does not describe the data), is not used to drop events. Returns (kept, dropped).
fn unsaturated(frame: &EventFrame, detectors: &[String]) -> (Vec<usize>, usize) {
    let n = frame.n_events();
    let mut sat = vec![false; n];
    for d in detectors {
        let Some(col) = frame.column_by_name(d) else {
            continue;
        };
        // an event with no number in a detector (NaN, infinity) cannot be ranked or averaged:
        // left in, one such event turns the split threshold into NaN and the control is refused
        for (s, &v) in sat.iter_mut().zip(&col.data) {
            if !v.is_finite() {
                *s = true;
            }
        }
        let Some(r) = col.meta.range.filter(|r| r.is_finite() && *r > 0.0) else {
            continue;
        };
        let top = r * (1.0 - 1e-4);
        let at_top = col.data.iter().filter(|&&v| f64::from(v) >= top).count();
        if at_top * 2 > n {
            continue;
        }
        for (s, &v) in sat.iter_mut().zip(&col.data) {
            if f64::from(v) >= top {
                *s = true;
            }
        }
    }
    let kept: Vec<usize> = (0..n).filter(|&i| !sat[i]).collect();
    let dropped = n - kept.len();
    (kept, dropped)
}

/// What one single-stain control contributed to an estimate, so the events used can be shown.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ControlReport {
    pub detector: String,
    pub events: usize,
    /// Events left out because a detector sat at the top of its range.
    pub saturated: usize,
    pub positive: usize,
    pub negative: usize,
    /// Threshold on the stained detector between negative and positive events.
    pub threshold: f64,
    /// Medians of the stained detector in the positive and the negative events (the negative is
    /// the unstained control's when one is given).
    pub pos_median: f64,
    pub neg_median: f64,
}

/// A spillover estimate with what each control contributed.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct AutoComp {
    #[serde(flatten)]
    pub spec: CompSpec,
    pub controls: Vec<ControlReport>,
}

/// Estimate a spillover matrix from single-stain controls. Saturated events (any detector at the
/// top of its range) are left out first. For control `i` (stained detector `d_i`), the rest are
/// split into negative/positive populations with a 2-means threshold on `d_i` (seeded at the
/// median); then `S[i][j] = (med_pos_j - med_neg_j) / (med_pos_i - med_neg_i)`. If `unstained` is
/// given, its per-detector medians (saturated events left out too) replace the control's own
/// negative medians. The detectors of the result are the controls' detectors in order.
pub fn auto_comp(
    controls: &[Control<'_>],
    unstained: Option<&EventFrame>,
) -> Result<CompSpec, CompError> {
    auto_comp_report(controls, unstained).map(|r| r.spec)
}

/// [`auto_comp`] with a report of the events each control contributed.
pub fn auto_comp_report(
    controls: &[Control<'_>],
    unstained: Option<&EventFrame>,
) -> Result<AutoComp, CompError> {
    if controls.is_empty() {
        return Err(CompError::NoControls);
    }
    let detectors: Vec<String> = controls.iter().map(|c| c.detector.to_string()).collect();
    let n = detectors.len();
    let mut values = vec![0.0f64; n * n];
    let mut reports = Vec::with_capacity(n);
    let unstained_kept = unstained.map(|u| unsaturated(u, &detectors).0);
    for (i, ctl) in controls.iter().enumerate() {
        let stained_idx = ctl
            .frame
            .column_index(&detectors[i])
            .ok_or_else(|| CompError::MissingDetector(detectors[i].clone()))?;
        let stained = &ctl.frame.columns()[stained_idx].data;
        if stained.len() < 20 {
            return Err(CompError::BadControl(detectors[i].clone()));
        }
        let (kept, saturated) = unsaturated(ctl.frame, &detectors);
        if kept.len() < 20 {
            return Err(CompError::BadControl(detectors[i].clone()));
        }
        let (neg, pos, threshold) = split(stained, &kept);
        if neg.len() < 10 || pos.len() < 10 {
            return Err(CompError::BadControl(detectors[i].clone()));
        }
        let mut delta = vec![0.0f64; n];
        let (mut pos_median, mut neg_median) = (0.0, 0.0);
        for (j, dj) in detectors.iter().enumerate() {
            let cj = ctl
                .frame
                .column_by_name(dj)
                .ok_or_else(|| CompError::MissingDetector(dj.clone()))?;
            let med_pos = median_at(&cj.data, &pos);
            let med_neg = match (unstained, &unstained_kept) {
                (Some(u), Some(k)) => match u.column_by_name(dj) {
                    Some(c) => median_at(&c.data, k),
                    None => median_at(&cj.data, &neg),
                },
                _ => median_at(&cj.data, &neg),
            };
            if j == i {
                pos_median = med_pos;
                neg_median = med_neg;
            }
            delta[j] = med_pos - med_neg;
        }
        if delta[i].abs() < f64::EPSILON {
            return Err(CompError::BadControl(detectors[i].clone()));
        }
        for j in 0..n {
            values[i * n + j] = if i == j { 1.0 } else { delta[j] / delta[i] };
        }
        reports.push(ControlReport {
            detector: detectors[i].clone(),
            events: stained.len(),
            saturated,
            positive: pos.len(),
            negative: neg.len(),
            threshold,
            pos_median,
            neg_median,
        });
    }
    Ok(AutoComp {
        spec: CompSpec { detectors, values },
        controls: reports,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use flowstate_frame::ColumnMeta;
    use proptest::prelude::*;
    use rand::{Rng, SeedableRng};
    use rand_chacha::ChaCha8Rng;

    fn names(n: usize) -> Vec<String> {
        (0..n).map(|i| format!("D{i}")).collect()
    }

    fn frame_from(cols: &[Vec<f32>], names: &[String]) -> EventFrame {
        let mut f = EventFrame::new(cols[0].len());
        for (c, n) in cols.iter().zip(names) {
            f.push_column(
                ColumnMeta {
                    name: n.clone(),
                    stain: None,
                    range: None,
                },
                c.clone(),
            )
            .unwrap();
        }
        f
    }

    fn gauss(rng: &mut ChaCha8Rng) -> f64 {
        let (u1, u2): (f64, f64) = (rng.random::<f64>().max(1e-12), rng.random());
        (-2.0 * u1.ln()).sqrt() * (2.0 * std::f64::consts::PI * u2).cos()
    }

    #[test]
    fn invert_known_matrix() {
        let s = CompSpec::new(names(2), vec![1.0, 0.2, 0.1, 1.0]);
        let inv = s.invert().unwrap();
        let det = 1.0 - 0.2 * 0.1;
        let expect = [1.0 / det, -0.2 / det, -0.1 / det, 1.0 / det];
        for (a, b) in inv.iter().zip(expect) {
            assert!((a - b).abs() < 1e-12);
        }
    }

    #[test]
    fn singular_and_bad_shapes_are_errors() {
        assert!(matches!(
            CompSpec::new(names(2), vec![1.0, 2.0, 2.0, 4.0]).invert(),
            Err(CompError::Singular(_))
        ));
        assert!(matches!(
            CompSpec::new(names(2), vec![1.0; 3]).invert(),
            Err(CompError::BadShape { .. })
        ));
        assert_eq!(
            CompSpec::new(names(1), vec![f64::NAN]).invert(),
            Err(CompError::NonFinite)
        );
    }

    #[test]
    fn apply_undoes_known_spillover() {
        let s = CompSpec::new(
            names(3),
            vec![1.0, 0.3, 0.05, 0.1, 1.0, 0.2, 0.0, 0.15, 1.0],
        );
        let truth: Vec<Vec<f32>> = vec![
            vec![100.0, 0.0, 50.0],
            vec![0.0, 200.0, 10.0],
            vec![5.0, 0.0, 300.0],
        ];
        // observed[j] = sum_i truth[i] * S[i][j]
        let obs: Vec<Vec<f32>> = (0..3)
            .map(|j| {
                (0..3)
                    .map(|e| {
                        (0..3)
                            .map(|i| f64::from(truth[i][e]) * s.get(i, j))
                            .sum::<f64>() as f32
                    })
                    .collect()
            })
            .collect();
        let f = frame_from(&obs, &s.detectors);
        let out = apply(&f, &s).unwrap();
        for (j, (idx, data)) in out.iter().enumerate() {
            assert_eq!(*idx, j);
            for e in 0..3 {
                assert!(
                    (data[e] - truth[j][e]).abs() < 1e-3,
                    "det {j} event {e}: {} vs {}",
                    data[e],
                    truth[j][e]
                );
            }
        }
    }

    #[test]
    fn apply_names_missing_detector() {
        let f = frame_from(&[vec![1.0]], &["D0".to_string()]);
        let err = apply(&f, &CompSpec::identity(vec!["D0".into(), "Nope".into()])).unwrap_err();
        assert_eq!(err, CompError::MissingDetector("Nope".into()));
    }

    #[test]
    fn auto_comp_recovers_synthetic_spillover() {
        let truth = [[1.0, 0.25, 0.04], [0.08, 1.0, 0.30], [0.01, 0.12, 1.0]];
        let dets = names(3);
        let mut rng = ChaCha8Rng::seed_from_u64(7);
        let n = 6000;
        let mut controls = Vec::new();
        for row in &truth {
            let mut cols = vec![vec![0.0f32; n]; 3];
            for e in 0..n {
                let positive = e % 2 == 0;
                let signal = if positive {
                    5000.0 * (1.0 + 0.3 * gauss(&mut rng)).max(0.2)
                } else {
                    0.0
                };
                for (j, col) in cols.iter_mut().enumerate() {
                    let v = 50.0 + 20.0 * gauss(&mut rng) + signal * row[j];
                    col[e] = v as f32;
                }
            }
            controls.push(frame_from(&cols, &dets));
        }
        let ctl: Vec<Control> = controls
            .iter()
            .enumerate()
            .map(|(i, f)| Control {
                detector: &dets[i],
                frame: f,
            })
            .collect();
        let est = auto_comp(&ctl, None).unwrap();
        for (i, row) in truth.iter().enumerate() {
            for (j, t) in row.iter().enumerate() {
                assert!(
                    (est.get(i, j) - t).abs() < 1e-2,
                    "S[{i}][{j}] = {} vs {}",
                    est.get(i, j),
                    t
                );
            }
        }
        // round trip: compensating a control with the estimate zeroes the off-target channels
        let out = apply(&controls[0], &est).unwrap();
        let pos_med = |col: &Vec<f32>| {
            let mut v: Vec<f32> = col.iter().step_by(2).copied().collect();
            median(&mut v)
        };
        assert!(pos_med(&out[1].1).abs() < 60.0);
    }

    #[test]
    fn auto_comp_leaves_out_events_without_a_number() {
        // one NaN in a control used to turn the split threshold into NaN and refuse the control
        let dets = names(2);
        let mut rng = ChaCha8Rng::seed_from_u64(11);
        let n = 2000;
        let truth = [[1.0, 0.2], [0.1, 1.0]];
        let mut controls = Vec::new();
        for row in &truth {
            let mut cols = vec![vec![0.0f32; n]; 2];
            for e in 0..n {
                let signal = if e % 2 == 0 { 5000.0 } else { 0.0 };
                for (j, col) in cols.iter_mut().enumerate() {
                    col[e] = (50.0 + 10.0 * gauss(&mut rng) + signal * row[j]) as f32;
                }
            }
            cols[0][17] = f32::NAN;
            cols[1][40] = f32::INFINITY;
            controls.push(frame_from(&cols, &dets));
        }
        let ctl: Vec<Control> = controls
            .iter()
            .enumerate()
            .map(|(i, f)| Control {
                detector: &dets[i],
                frame: f,
            })
            .collect();
        let est = auto_comp(&ctl, None).unwrap();
        assert!((est.get(0, 1) - 0.2).abs() < 1e-2, "{}", est.get(0, 1));
        assert!((est.get(1, 0) - 0.1).abs() < 1e-2, "{}", est.get(1, 0));
    }

    #[test]
    fn a_detector_named_twice_is_refused() {
        let spec = CompSpec {
            detectors: vec!["A".into(), "A".into()],
            values: vec![1.0, 0.2, 0.1, 1.0],
        };
        assert!(matches!(
            spec.validate(),
            Err(CompError::DuplicateDetector(d)) if d == "A"
        ));
    }

    #[test]
    fn auto_comp_leaves_out_saturated_events() {
        // bead-like control: a big negative peak, a positive peak at 30k with 10% spill into D1, and
        // a few events pinned at the top of the range in both detectors (the 2-means split used to
        // take those as "the positives", giving a spill of ~100%)
        let dets = names(2);
        let mut rng = ChaCha8Rng::seed_from_u64(3);
        let range = 1_048_576.0f64;
        let (mut d0, mut d1) = (Vec::new(), Vec::new());
        for e in 0..20_000 {
            let (a, b) = if e < 100 {
                ((range - 1.0) as f32, (range - 1.0) as f32)
            } else if e % 5 == 0 {
                let s = 30_000.0 * (1.0 + 0.2 * gauss(&mut rng));
                (s as f32, (0.1 * s + 50.0 * gauss(&mut rng)) as f32)
            } else {
                (
                    (100.0 * gauss(&mut rng)) as f32,
                    (100.0 * gauss(&mut rng)) as f32,
                )
            };
            d0.push(a);
            d1.push(b);
        }
        let mut f = EventFrame::new(d0.len());
        for (name, col) in dets.iter().zip([d0, d1]) {
            f.push_column(
                ColumnMeta {
                    name: name.clone(),
                    stain: None,
                    range: Some(range),
                },
                col,
            )
            .unwrap();
        }
        let r = auto_comp_report(
            &[Control {
                detector: "D0",
                frame: &f,
            }],
            None,
        )
        .unwrap();
        assert_eq!(r.controls[0].saturated, 100);
        assert!(r.controls[0].positive > 3000, "{:?}", r.controls[0]);
        assert!(r.controls[0].pos_median < 40_000.0);
        // D1 is not a control here: the 1x1 estimate only has D0; check the ratio directly
        let two = [
            Control {
                detector: "D0",
                frame: &f,
            },
            Control {
                detector: "D1",
                frame: &f,
            },
        ];
        let est = auto_comp_report(&two, None).unwrap();
        assert!(
            (est.spec.get(0, 1) - 0.1).abs() < 0.01,
            "{}",
            est.spec.get(0, 1)
        );
    }

    #[test]
    fn auto_comp_rejects_degenerate_controls() {
        let dets = names(1);
        let f = frame_from(&[vec![1.0; 100]], &dets);
        assert!(matches!(
            auto_comp(
                &[Control {
                    detector: "D0",
                    frame: &f
                }],
                None
            ),
            Err(CompError::BadControl(_))
        ));
        assert_eq!(auto_comp(&[], None), Err(CompError::NoControls));
    }

    proptest! {
        #[test]
        fn inverse_times_matrix_is_identity(n in 1usize..7, seed in any::<u64>()) {
            let mut rng = ChaCha8Rng::seed_from_u64(seed);
            let mut m = vec![0.0f64; n * n];
            for i in 0..n { for j in 0..n { m[i * n + j] = if i == j { 1.0 } else { rng.random::<f64>() * 0.4 / n as f64 }; } }
            let inv = invert_matrix(&m, n).unwrap();
            for i in 0..n { for j in 0..n {
                let v: f64 = (0..n).map(|k| m[i * n + k] * inv[k * n + j]).sum();
                let target = if i == j { 1.0 } else { 0.0 };
                prop_assert!((v - target).abs() < 1e-10);
            } }
        }
    }
}
