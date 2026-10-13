//! Non-negative least squares compensation for mass channels (CATALYST `compCytof`).
//!
//! Observed intensities are `y = x S` for true intensities `x >= 0`, where `S[i][j]` is the
//! fraction of metal `i` that spills into detector `j` (diagonal 1). Each event solves
//! `min ||S^T x - y||` subject to `x >= 0` with a Lawson-Hanson active-set method on the Gram form,
//! warm-started from the unconstrained solution so the common case costs one small solve.

use flowstate_frame::EventFrame;
use serde::{Deserialize, Serialize};

use crate::CytofError;
use crate::linalg::{median, otsu, solve};

/// Spillover matrix: row-major `n x n`, row = source metal, column = detector, diagonal 1.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Spill {
    pub channels: Vec<String>,
    pub values: Vec<f64>,
}

impl Spill {
    pub fn n(&self) -> usize {
        self.channels.len()
    }
    fn validate(&self) -> Result<(), CytofError> {
        let n = self.n();
        if n == 0 || self.values.len() != n * n {
            return Err(CytofError::Invalid(
                "spillover must be n x n with n >= 1".into(),
            ));
        }
        if self.values.iter().any(|v| !v.is_finite() || *v < 0.0) {
            return Err(CytofError::Invalid(
                "spillover values must be finite and non-negative".into(),
            ));
        }
        Ok(())
    }
}

/// Solve `min ||A x - b||, x >= 0` for row-major `a` (`m x n`).
pub fn nnls(a: &[f64], m: usize, n: usize, b: &[f64]) -> Vec<f64> {
    if a.len() != m * n || b.len() != m {
        return vec![0.0; n];
    }
    let mut g = vec![0.0; n * n];
    for i in 0..n {
        for k in i..n {
            let s: f64 = (0..m).map(|r| a[r * n + i] * a[r * n + k]).sum();
            g[i * n + k] = s;
            g[k * n + i] = s;
        }
    }
    let h: Vec<f64> = (0..n)
        .map(|i| (0..m).map(|r| a[r * n + i] * b[r]).sum())
        .collect();
    nnls_gram(&g, &h, n, None)
}

fn solve_passive(g: &[f64], h: &[f64], n: usize, p: &[bool]) -> Option<Vec<f64>> {
    let idx: Vec<usize> = (0..n).filter(|&j| p[j]).collect();
    let k = idx.len();
    let tr: f64 = idx.iter().map(|&j| g[j * n + j]).sum::<f64>() / k.max(1) as f64;
    let mut a = vec![0.0; k * k];
    for (r, &i) in idx.iter().enumerate() {
        for (c, &j) in idx.iter().enumerate() {
            a[r * k + c] = g[i * n + j] + if r == c { 1e-12 * tr.max(1e-300) } else { 0.0 };
        }
    }
    let rhs: Vec<f64> = idx.iter().map(|&i| h[i]).collect();
    let z = solve(a, rhs, k).ok()?;
    let mut out = vec![0.0; n];
    for (r, &i) in idx.iter().enumerate() {
        out[i] = z[r];
    }
    Some(out)
}

/// Lawson-Hanson on the normal equations `G x = h` (`G = A^T A`, `h = A^T b`), optional initial passive set.
pub fn nnls_gram(g: &[f64], h: &[f64], n: usize, warm: Option<&[bool]>) -> Vec<f64> {
    let tol = 1e-10 * g.iter().fold(0.0f64, |a, v| a.max(v.abs())).max(1e-300);
    let mut x = vec![0.0; n];
    let mut p: Vec<bool> = warm.map_or_else(|| vec![false; n], <[bool]>::to_vec);
    for _ in 0..(3 * n + 10) {
        // inner loop: make the passive-set solution feasible
        if p.iter().any(|&v| v) {
            for _ in 0..(n + 5) {
                let Some(z) = solve_passive(g, h, n, &p) else {
                    return x;
                };
                if (0..n).all(|j| !p[j] || z[j] > 0.0) {
                    x = z;
                    break;
                }
                let alpha = (0..n)
                    .filter(|&j| p[j] && z[j] <= 0.0)
                    .map(|j| x[j] / (x[j] - z[j]).max(1e-300))
                    .fold(f64::INFINITY, f64::min)
                    .clamp(0.0, 1.0);
                for j in 0..n {
                    x[j] += alpha * (z[j] - x[j]);
                }
                for j in 0..n {
                    if p[j] && x[j] <= tol {
                        p[j] = false;
                        x[j] = 0.0;
                    }
                }
                if !p.iter().any(|&v| v) {
                    break;
                }
            }
        }
        // KKT check on the active set
        let w: Vec<f64> = (0..n)
            .map(|j| h[j] - (0..n).map(|k| g[j * n + k] * x[k]).sum::<f64>())
            .collect();
        let best = (0..n)
            .filter(|&j| !p[j] && w[j] > tol)
            .max_by(|&a, &b| w[a].total_cmp(&w[b]));
        match best {
            Some(j) => p[j] = true,
            None => break,
        }
    }
    x
}

/// Compensate mass channels. Returns `(column index, compensated values)` for every spill channel.
pub fn nnls_comp(frame: &EventFrame, spill: &Spill) -> Result<Vec<(usize, Vec<f32>)>, CytofError> {
    spill.validate()?;
    let n = spill.n();
    let cols: Vec<usize> = spill
        .channels
        .iter()
        .map(|c| {
            frame
                .column_index(c)
                .ok_or_else(|| CytofError::MissingChannel(c.clone()))
        })
        .collect::<Result<_, _>>()?;
    let s = &spill.values;
    // G[i][k] = sum_j S[i][j] S[k][j]  (A = S^T)
    let mut g = vec![0.0; n * n];
    for i in 0..n {
        for k in 0..n {
            g[i * n + k] = (0..n).map(|j| s[i * n + j] * s[k * n + j]).sum();
        }
    }
    let ne = frame.n_events();
    let data: Vec<&[f32]> = cols
        .iter()
        .map(|&c| frame.columns()[c].data.as_slice())
        .collect();
    let mut out: Vec<Vec<f32>> = vec![vec![0.0; ne]; n];
    let mut y = vec![0.0; n];
    let mut h = vec![0.0; n];
    let all = vec![true; n];
    for e in 0..ne {
        let mut finite = true;
        for j in 0..n {
            y[j] = data[j][e] as f64;
            finite &= y[j].is_finite();
        }
        if !finite {
            for o in &mut out {
                o[e] = f32::NAN;
            }
            continue;
        }
        for i in 0..n {
            h[i] = (0..n).map(|j| s[i * n + j] * y[j]).sum();
        }
        let x = match solve_passive(&g, &h, n, &all) {
            Some(u) if u.iter().all(|&v| v >= 0.0) => u,
            Some(u) => {
                let warm: Vec<bool> = u.iter().map(|&v| v > 0.0).collect();
                nnls_gram(&g, &h, n, Some(&warm))
            }
            None => nnls_gram(&g, &h, n, None),
        };
        for i in 0..n {
            out[i][e] = x[i] as f32;
        }
    }
    Ok(cols.into_iter().zip(out).collect())
}

/// A single-stain bead control: the metal it carries and its events.
pub struct SingleStain<'a> {
    pub channel: &'a str,
    pub frame: &'a EventFrame,
}

/// Estimate a spillover matrix from single-stained controls: for control `i`, positive events are
/// those above an Otsu cutoff on `asinh(x_i / cofactor)` and `S[i][j]` is the median of
/// `x_j / x_i` over them. Values below `1e-3` are zeroed (CATALYST default). Channels without a
/// control keep an identity row.
pub fn estimate_spillover(
    controls: &[SingleStain<'_>],
    channels: &[String],
    cofactor: f64,
    min_events: usize,
) -> Result<Spill, CytofError> {
    let n = channels.len();
    let mut values = vec![0.0; n * n];
    for i in 0..n {
        values[i * n + i] = 1.0;
    }
    for ctl in controls {
        let i = channels
            .iter()
            .position(|c| c == ctl.channel)
            .ok_or_else(|| CytofError::MissingChannel(ctl.channel.into()))?;
        let own = ctl
            .frame
            .column_by_name(ctl.channel)
            .ok_or_else(|| CytofError::MissingChannel(ctl.channel.into()))?;
        let t: Vec<f64> = own
            .data
            .iter()
            .map(|&x| crate::asinh_cofactor(x, cofactor))
            .collect();
        let cut =
            otsu(&t, 256).ok_or_else(|| CytofError::TooFew(format!("control {}", ctl.channel)))?;
        let pos: Vec<usize> = (0..t.len())
            .filter(|&e| t[e] > cut && own.data[e] > 0.0)
            .collect();
        if pos.len() < min_events.max(1) {
            return Err(CytofError::TooFew(format!(
                "control {} has {} positive events, need {}",
                ctl.channel,
                pos.len(),
                min_events.max(1)
            )));
        }
        for (j, name) in channels.iter().enumerate() {
            if j == i {
                continue;
            }
            let col = ctl
                .frame
                .column_by_name(name)
                .ok_or_else(|| CytofError::MissingChannel(name.clone()))?;
            let mut r: Vec<f64> = pos
                .iter()
                .map(|&e| col.data[e] as f64 / own.data[e] as f64)
                .filter(|v| v.is_finite())
                .collect();
            let s = median(&mut r).unwrap_or(0.0);
            values[i * n + j] = if s < 1e-3 { 0.0 } else { s };
        }
    }
    Ok(Spill {
        channels: channels.to_vec(),
        values,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nnls_matches_known_solutions() {
        // unconstrained optimum is feasible
        let a = [1.0, 0.0, 0.0, 1.0, 1.0, 1.0];
        let x = nnls(&a, 3, 2, &[1.0, 2.0, 3.0]);
        assert!((x[0] - 1.0).abs() < 1e-9 && (x[1] - 2.0).abs() < 1e-9);
        // unconstrained optimum is negative in x1, so the constraint binds
        let x = nnls(&[1.0, 1.0, 0.0, 1.0], 2, 2, &[1.0, -1.0]);
        assert!(x.iter().all(|&v| v >= 0.0));
        assert!((x[0] - 1.0).abs() < 1e-9 && x[1].abs() < 1e-9, "{x:?}");
    }
}
