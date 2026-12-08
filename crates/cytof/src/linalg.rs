//! Tiny dense linear algebra and 1-D statistics helpers (row-major, f64).

use crate::CytofError;

/// Median of a slice (reorders it). Empty input gives `None`; non-finite values must be removed first.
pub fn median(v: &mut [f64]) -> Option<f64> {
    let n = v.len();
    if n == 0 {
        return None;
    }
    let mid = n / 2;
    let (_, hi, _) = v.select_nth_unstable_by(mid, |a, b| a.total_cmp(b));
    let hi = *hi;
    if n % 2 == 1 {
        return Some(hi);
    }
    let lo = v[..mid].iter().copied().fold(f64::NEG_INFINITY, f64::max);
    Some(0.5 * (lo + hi))
}

/// Otsu threshold of finite values over `bins` equal-width bins. Degenerate input gives the midpoint.
pub fn otsu(values: &[f64], bins: usize) -> Option<f64> {
    let (mut lo, mut hi) = (f64::INFINITY, f64::NEG_INFINITY);
    for &v in values.iter().filter(|v| v.is_finite()) {
        lo = lo.min(v);
        hi = hi.max(v);
    }
    if !(lo.is_finite() && hi.is_finite()) {
        return None;
    }
    if hi <= lo {
        return Some(lo);
    }
    let bins = bins.max(2);
    let w = (hi - lo) / bins as f64;
    let mut h = vec![0f64; bins];
    let mut total = 0.0;
    for &v in values.iter().filter(|v| v.is_finite()) {
        let b = (((v - lo) / w) as usize).min(bins - 1);
        h[b] += 1.0;
        total += 1.0;
    }
    let sum_all: f64 = h.iter().enumerate().map(|(i, c)| i as f64 * c).sum();
    let (mut w0, mut s0, mut best, mut best_i) = (0.0, 0.0, -1.0, 0usize);
    for (i, c) in h.iter().enumerate().take(bins - 1) {
        w0 += c;
        s0 += i as f64 * c;
        let w1 = total - w0;
        if w0 == 0.0 || w1 == 0.0 {
            continue;
        }
        let (m0, m1) = (s0 / w0, (sum_all - s0) / w1);
        let between = w0 * w1 * (m0 - m1) * (m0 - m1);
        if between > best {
            best = between;
            best_i = i;
        }
    }
    Some(lo + (best_i as f64 + 1.0) * w)
}

/// Solve `A x = b` (A is n x n row-major) by Gauss-Jordan with partial pivoting. `a` and `b` are consumed.
pub fn solve(mut a: Vec<f64>, mut b: Vec<f64>, n: usize) -> Result<Vec<f64>, CytofError> {
    for col in 0..n {
        let mut piv = col;
        let mut best = a[col * n + col].abs();
        for r in col + 1..n {
            let v = a[r * n + col].abs();
            if v > best {
                best = v;
                piv = r;
            }
        }
        if best < 1e-300 || !best.is_finite() {
            return Err(CytofError::Singular("pivot is zero".into()));
        }
        if piv != col {
            for c in 0..n {
                a.swap(col * n + c, piv * n + c);
            }
            b.swap(col, piv);
        }
        let d = a[col * n + col];
        for r in 0..n {
            if r == col {
                continue;
            }
            let f = a[r * n + col] / d;
            if f != 0.0 {
                for c in col..n {
                    a[r * n + c] -= f * a[col * n + c];
                }
                b[r] -= f * b[col];
            }
        }
    }
    Ok((0..n).map(|i| b[i] / a[i * n + i]).collect())
}

/// Inverse of an n x n row-major matrix.
pub fn invert(a: &[f64], n: usize) -> Result<Vec<f64>, CytofError> {
    let mut out = vec![0.0; n * n];
    for j in 0..n {
        let mut e = vec![0.0; n];
        e[j] = 1.0;
        let col = solve(a.to_vec(), e, n)?;
        for i in 0..n {
            out[i * n + j] = col[i];
        }
    }
    Ok(out)
}

/// Mean and (sample) covariance of `rows` points of dimension `d` (row-major), plus a ridge on the diagonal.
pub fn mean_cov(data: &[f64], rows: usize, d: usize, ridge: f64) -> (Vec<f64>, Vec<f64>) {
    let mut mean = vec![0.0; d];
    for r in 0..rows {
        for j in 0..d {
            mean[j] += data[r * d + j];
        }
    }
    for m in &mut mean {
        *m /= rows.max(1) as f64;
    }
    let mut cov = vec![0.0; d * d];
    for r in 0..rows {
        for i in 0..d {
            let di = data[r * d + i] - mean[i];
            for j in i..d {
                cov[i * d + j] += di * (data[r * d + j] - mean[j]);
            }
        }
    }
    let denom = (rows.max(2) - 1) as f64;
    for i in 0..d {
        for j in i..d {
            cov[i * d + j] /= denom;
            cov[j * d + i] = cov[i * d + j];
        }
        cov[i * d + i] += ridge;
    }
    (mean, cov)
}

/// Squared Mahalanobis distance given the inverse covariance.
pub fn mahalanobis_sq(x: &[f64], mean: &[f64], cov_inv: &[f64]) -> f64 {
    let d = mean.len();
    let diff: Vec<f64> = (0..d).map(|i| x[i] - mean[i]).collect();
    let mut s = 0.0;
    for i in 0..d {
        let mut row = 0.0;
        for j in 0..d {
            row += cov_inv[i * d + j] * diff[j];
        }
        s += diff[i] * row;
    }
    s
}

/// Inverse of the standard normal CDF (Acklam's rational approximation, |err| < 1.2e-9).
pub fn norm_ppf(p: f64) -> f64 {
    const A: [f64; 6] = [
        -3.969683028665376e+01,
        2.209460984245205e+02,
        -2.759285104469687e+02,
        1.383_577_518_672_69e2,
        -3.066479806614716e+01,
        2.506628277459239e+00,
    ];
    const B: [f64; 5] = [
        -5.447609879822406e+01,
        1.615858368580409e+02,
        -1.556989798598866e+02,
        6.680131188771972e+01,
        -1.328068155288572e+01,
    ];
    const C: [f64; 6] = [
        -7.784894002430293e-03,
        -3.223964580411365e-01,
        -2.400758277161838e+00,
        -2.549732539343734e+00,
        4.374664141464968e+00,
        2.938163982698783e+00,
    ];
    const D: [f64; 4] = [
        7.784695709041462e-03,
        3.224671290700398e-01,
        2.445134137142996e+00,
        3.754408661907416e+00,
    ];
    let p = p.clamp(1e-12, 1.0 - 1e-12);
    if p < 0.02425 {
        let q = (-2.0 * libm::log(p)).sqrt();
        (((((C[0] * q + C[1]) * q + C[2]) * q + C[3]) * q + C[4]) * q + C[5])
            / ((((D[0] * q + D[1]) * q + D[2]) * q + D[3]) * q + 1.0)
    } else if p <= 1.0 - 0.02425 {
        let q = p - 0.5;
        let r = q * q;
        (((((A[0] * r + A[1]) * r + A[2]) * r + A[3]) * r + A[4]) * r + A[5]) * q
            / (((((B[0] * r + B[1]) * r + B[2]) * r + B[3]) * r + B[4]) * r + 1.0)
    } else {
        -norm_ppf(1.0 - p)
    }
}

/// Chi-square quantile via the Wilson-Hilferty approximation (good to ~1% for df >= 2).
pub fn chi2_quantile(p: f64, df: usize) -> f64 {
    let k = df.max(1) as f64;
    let z = norm_ppf(p);
    let c = 2.0 / (9.0 * k);
    k * (1.0 - c + z * c.sqrt()).powi(3)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn median_even_odd() {
        assert_eq!(median(&mut [3.0, 1.0, 2.0]), Some(2.0));
        assert_eq!(median(&mut [4.0, 1.0, 2.0, 3.0]), Some(2.5));
        assert_eq!(median(&mut []), None);
    }

    #[test]
    fn chi2_matches_tables() {
        assert!((chi2_quantile(0.999, 6) - 22.458).abs() < 0.5);
        assert!((chi2_quantile(0.99, 4) - 13.277).abs() < 0.4);
    }

    #[test]
    fn solve_and_invert() {
        let a = vec![2.0, 1.0, 1.0, 3.0];
        let x = solve(a.clone(), vec![3.0, 5.0], 2).unwrap();
        assert!((x[0] - 0.8).abs() < 1e-12 && (x[1] - 1.4).abs() < 1e-12);
        let inv = invert(&a, 2).unwrap();
        assert!((inv[0] - 0.6).abs() < 1e-12 && (inv[1] + 0.2).abs() < 1e-12);
        assert!(solve(vec![0.0, 0.0, 0.0, 0.0], vec![1.0, 1.0], 2).is_err());
    }

    #[test]
    fn otsu_splits_bimodal() {
        let v: Vec<f64> = (0..100).map(|i| if i < 50 { 1.0 } else { 9.0 }).collect();
        let t = otsu(&v, 64).unwrap();
        assert!(t > 1.0 && t < 9.0);
    }
}
